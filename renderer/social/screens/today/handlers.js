// screens/today/handlers.js — Today delegated actions + route loader.
//
// V5 Today (docs/v5-redesign). Handlers mutate the ONE shared `state` object
// (passed as `ctx` by the central dispatch — ctx === state) and re-render via
// the shared pump (ctx._render for pure UI toggles, ctx._rerenderWithLoad for
// data reloads). Never a second render loop.
//
// The Goals write-flow (goal-create-open/-cancel/-form-field/-form-submit) + _buildGoalPayload are preserved verbatim from the prior Today —
// same action names, same payload building, same createGoal call,
// same dead-control and focus-preservation rules — because that flow is already
// correct and tested — the goals WIDGET is the flow's next home (SD-U20-2).
// today-refresh survives the swap as every widget's typed-error retry action
// (screens/today/_ui.js); the three signals-only actions that used to sit
// beside it were deleted with signals.js by U-90.
// today-open-mover is the restored descend-drill into Explore (fix-wave
// today.C1), still routed through the shared drillTo() consolidation. Its
// sibling today-open-pin retired at S9 · U1 — see the note at its former site.
import { deskSourceCards } from './desk-context.js';
import { createGoal } from '../../adapters/goals-adapter.js';
import { showToast, undoToast } from '../../core/toast.js';
// 1.9 Plan D, Today Task 2: board and task undo live on the app's one stack.
import { pushUndo } from '../../core/undo-stack.js';
import { layerAbove } from '../../core/focus-layers.js';
import { drillTo } from '../../adapters/drill.js';
import { HUB_METRICS, makeRef } from '../explore/series-catalog.js';
// Saved Explore questions (migration 047) — the Explore-pin card's door.
import { loadSavedInvestigationsVM } from '../../adapters/investigations-adapter.js';
import { investigationSeed } from '../explore/answer.js';
// release-18 insights: a store change (sweep, sync edition, capture, import)
// marks every card's reading as due for a re-read on the next route load.
import { onDataEpoch } from '../../core/vm-cache.js';

// U-90 (W4, U20-SWAP-RECIPE.md §5 — THE TODAY SWAP): `SECTIONS` and
// `DEFAULT_SECTION` are DELETED along with the briefing Today they belonged to.
// The three sub-tabs (Signals · Briefing · Goals) and the topbar subbar that
// hosted them are gone; the customizable widget board is the whole screen now
// and has no sub-navigation. `_setTodaySection` and the `routeActions`
// 'subbar-select' entry that called it are deleted with them (a subbar that no
// longer renders can emit nothing), as is the briefing `load()`.

// Local 'YYYY-MM-DD' for today — the cadence window_anchor seed (a historical
// marker; the rolling window auto-advances from window_unit + today server-side).
function _todayLocal() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// Build the goals:create payload from the live form state. Returns { payload }
// or { error } for a client-side gap (the write-model + validator are the
// authoritative gate).
function _buildGoalPayload(type, draft) {
  const d = draft || {};
  const title = (d.title || '').trim();
  const target = Number(d.target);
  if (!title) return { error: 'Give the goal a title.' };
  if (!Number.isInteger(target) || target < 1) return { error: 'Target must be a whole number above 0.' };

  if (type === 'content_cadence') {
    const windowUnit = d.windowUnit === 'month' ? 'month' : 'week';
    return { payload: {
      type, title, target, windowUnit, windowAnchor: _todayLocal(),
      platform: (d.platform || '').trim(), marker: (d.marker || '').trim(),
    } };
  }
  if (type === 'placement_target') {
    if (!d.deadline) return { error: 'Pick a deadline date.' };
    return { payload: { type, title, target, windowUnit: 'deadline', windowAnchor: d.deadline } };
  }
  if (type === 'metric_target') {
    if (!d.platform) return { error: 'Pick a platform.' };
    if (!d.metricKey) return { error: 'Pick a metric.' };
    if (!d.deadline) return { error: 'Pick a deadline date.' };
    return { payload: {
      type, title, target, windowUnit: 'deadline', windowAnchor: d.deadline,
      platform: d.platform, metricKey: d.metricKey,
    } };
  }
  return { error: 'Unknown goal type.' };
}

// A mover's metricKey ('followers'|'engagement'|'postViews'|'streamsTotal')
// maps 1:1 onto a metric-catalog id; the series ref is built through the
// EXPORTED ref grammar + EXPORTED catalog (screens/explore/series-catalog.js's
// makeRef / HUB_METRICS — S9 · U1 relocated both there from the deleted
// hub.js / series-model.js), never a local duplicate of either.
function seriesRefForMetric(metricKey) {
  const meta = HUB_METRICS.find((m) => m.id === metricKey);
  if (!meta) return null;
  return meta.kind === 'perPlatform' ? makeRef(meta.id, '*') : meta.id;
}

// Action handlers registered into core/events.js. Signature:
//   (target, ctx, eventType, event) => …  (ctx === the shared app state)
export const actions = {
  // U-90 (THE TODAY SWAP): the three SIGNALS-only handlers that lived here —
  // 'today-signal-filter', 'today-why' and 'today-signals-expand' — are
  // DELETED with signals.js, the only file that ever emitted them. Handlers
  // whose sole emitter is gone are dead dispatch entries, and a dead entry is
  // what makes a later reader believe a control still exists.
  //
  // Manual refresh — reload the route (keeps prior data visible while it
  // reloads; the shared pump sets routeLoading and re-renders). STILL LIVE
  // after the swap: screens/today/_ui.js's `sectionError` wires every widget's
  // typed error-state retry button to this action.
  'today-refresh': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    // release-18 insights: a manual refresh re-reads the CARDS too (not only
    // the route's VM), each keeping its last numbers under the stale marker.
    markWidgetDataStale();
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  },

  // ── Descend-drills into Explore (restored, fix-wave today.C1) ──────────────

  // A mover Signal row → Explore, preconfigured to that mover's OWN metric
  // (DESIGN-SPEC §4.1: "mover click → Explore preconfigured"). The generic
  // "Open Explore" footer link is not a substitute: this one carries the
  // metric. Routes through the shared drillTo() helper (adapters/drill.js) so
  // it pushes a 'total' breadcrumb frame (a mover IS an account-wide metric
  // total, pre any per-platform breakdown) labeled with the metric's own
  // display name.
  //
  // S9 · U1 (excision): the `seed` this drill used to carry — an
  // `exploreConfig` of one series ref plus `exploreMode: 'overlay'` — is
  // DELETED with the series builder those two fields configured (§2.4). The
  // NAVIGATION is unchanged and still carries the mover's own label into the
  // breadcrumb; what it no longer does is write two state fields Explore
  // stopped reading. `seriesRefForMetric` stays because the ref it derives is
  // still the honest guard on "is this mover even chartable" — a metricKey
  // outside the catalog is a no-op rather than a navigation to a question the
  // board cannot ask.
  'today-open-mover': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const metricKey = target && target.dataset ? target.dataset.metricKey : null;
    const ref = seriesRefForMetric(metricKey);
    if (!ref) return;
    const meta = HUB_METRICS.find((m) => m.id === metricKey);
    await drillTo(ctx, {
      level: 'total',
      label: (meta && meta.label) || 'Explore',
      route: 'explore',
    });
  },

  // S9 · U1 (excision): 'today-open-pin' is DELETED. It read the legacy
  // `sa_explore_views` localStorage store and seeded `exploreConfig` /
  // `exploreMode` to reopen a saved series-builder view — a store with no
  // writer left and a builder with no renderer left (§2.3 rules saved views
  // superseded by SQLite investigations, migration 047). It was ALREADY
  // orphaned besides: no Today widget emits `data-pin-id` (grep across
  // renderer/** finds only this handler's own read), so it was a dispatch
  // entry no click could reach. The live saved-question door is the
  // investigations card above, which re-runs the question rather than
  // restoring a chart configuration.

  // ── Goals: new-goal inline form (all state on ctx; dead-control rule) ──

  // Live look 2: Needs you's "Open" on open tasks. The Journal is a shell
  // zone, not a route (screens/journal/index.js): it opens the way ⌘K's task
  // entries open it (command-palette.js), the dock shown, filtered to tasks.
  'today-journal-tasks': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.journalOpen = true;
    ctx.journalFilterKind = 'task';
    if (typeof ctx._render === 'function') ctx._render();
  },

  // Live look 2: the sheet is keyboard-safe. Focus moves into it on open;
  // Escape closes it (goalSheetKeys); Cancel, Escape and a save return focus
  // to the control that opened it; leaving Today closes it (index.js load).
  'goal-create-open': (target, ctx) => {
    ctx.goalFormOpen = true;
    if (!ctx.goalFormType) ctx.goalFormType = 'content_cadence';
    ctx.goalFormDraft = {};
    ctx.goalFormError = '';
    ctx.goalFormBusy = false;
    rememberGoalOpener(target, ctx);
    if (typeof ctx._render === 'function') ctx._render();
    focusGoalSheet();
  },

  'goal-create-cancel': (target, ctx) => {
    closeGoalSheet(ctx);
  },

  // A form field changed. Persist into the draft. Re-render ONLY when the field
  // changes the visible field set (type) or a dependent option (metricKey/
  // platform → stale-warning). Text/number inputs persist SILENTLY so the input
  // never loses focus mid-edit; submit reads the live draft.
  'goal-form-field': (target, ctx, eventType) => {
    if (target && target.tagName === 'SELECT' && eventType !== 'change') return;
    const name = (target && (target.name || (target.dataset && target.dataset.field))) || '';
    if (!name) return;
    if (!ctx.goalFormDraft || typeof ctx.goalFormDraft !== 'object') ctx.goalFormDraft = {};
    const value = target.value != null ? target.value : '';
    ctx.goalFormError = '';
    if (name === 'type') {
      ctx.goalFormType = value;
      ctx.goalFormDraft = {}; // a fresh field set for the new type
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    ctx.goalFormDraft[name] = value;
    if (name === 'metricKey' || name === 'platform') {
      if (typeof ctx._render === 'function') ctx._render(); // refresh capturability/stale hint
    }
  },

  'goal-form-submit': async (target, ctx) => {
    if (ctx.goalFormBusy) return; // guard double-submit
    const type = ctx.goalFormType || 'content_cadence';
    const built = _buildGoalPayload(type, ctx.goalFormDraft);
    if (built.error) {
      ctx.goalFormError = built.error;
      if (typeof ctx._render === 'function') ctx._render();
      return;
    }
    ctx.goalFormBusy = true;
    ctx.goalFormError = '';
    if (typeof ctx._render === 'function') ctx._render();
    const result = await createGoal(ctx.activeArtistId, built.payload);
    ctx.goalFormBusy = false;
    if (result && result.ok) {
      ctx.goalFormOpen = false;
      ctx.goalFormDraft = {};
      ctx.goalFormError = '';
      _goalOpener = null;
      // optimize-16: the Goal card already holds a reading, and the route
      // reload only re-reads cards WITHOUT one — so its answer is dropped here
      // or the new goal would not appear until the app restarted.
      invalidateWidgetsByTemplate(['goal-tracker', 'goal']);
      if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
    } else {
      ctx.goalFormError = (result && result.error) || 'Could not create goal';
      if (typeof ctx._render === 'function') ctx._render();
    }
  },
  // goal-archive was deleted 2026-09-30 (1.6 reachability audit): nothing
  // emits it; archiving lives in components/goal-editor.js.
};

// U-90 (THE TODAY SWAP): the briefing `routeActions` ('subbar-select') and the
// briefing `load()` are DELETED. Today's route-scoped verb set is now the
// board's own 18-verb vocabulary (`boardActions`, below), registered under
// 'today' by index.js, and Today's `load()` is the board's — both live further
// down this file. state.today has no writer left; the board reads
// state.todayBoard.

// Export the payload builder for unit tests (mirrors the prior module's
// testable surface without exposing it to the action registry).
export { _buildGoalPayload };

// ── the goal sheet's keyboard (live look 2, 2026-11-17) ──────────────────────
//
// The control that opened the sheet, found again after a render replaces it:
// its tile's iid when it has one, else the first "+ Goal" door on the page.
let _goalOpener = null; // { wid } | null
let _goalCtx = null;

function rememberGoalOpener(target, ctx) {
  _goalCtx = ctx || null;
  const card = target && typeof target.closest === 'function' ? target.closest('[data-wid]') : null;
  _goalOpener = { wid: card ? card.getAttribute('data-wid') : null };
}

function goalOpenerEl() {
  const d = doc();
  if (!d) return null;
  const sel = '[data-action="goal-create-open"]';
  const wid = _goalOpener && _goalOpener.wid;
  const inCard = wid ? d.querySelector('[data-wid="' + String(wid).replace(/["\\]/g, '') + '"] ' + sel) : null;
  return inCard || d.querySelector(sel);
}

/** Focus the sheet's first field, after the render that drew it. */
export function focusGoalSheet() {
  const d = doc();
  if (!d) return false;
  const go = () => {
    const el = d.querySelector('.goal-sheet select, .goal-sheet input, .goal-sheet textarea, .goal-sheet button');
    if (!el || typeof el.focus !== 'function') return false;
    const a = d.activeElement;
    if (a && typeof a.closest === 'function' && a.closest('.goal-sheet')) return true;
    el.focus();
    return true;
  };
  // Measured live: the app's render lands after this handler returns, so the
  // first try finds the old DOM. Try again once the frame has painted.
  const now = go();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { go(); });
  if (typeof setTimeout === 'function') setTimeout(go, 120);
  return now;
}

/** Close the sheet (Cancel, Escape, leaving Today) and give focus back. */
export function closeGoalSheet(ctx, { refocus = true, render = true } = {}) {
  const c = ctx || _goalCtx;
  if (!c) return;
  c.goalFormOpen = false;
  c.goalFormDraft = {};
  c.goalFormError = '';
  c.goalFormBusy = false;
  if (render && typeof c._render === 'function') c._render();
  if (refocus) {
    const el = goalOpenerEl();
    if (el && typeof el.focus === 'function') el.focus();
  }
  _goalOpener = null;
}

/**
 * goalSheetKeys(event) -> true when Escape closed the sheet. Escape closes it
 * from inside the sheet and from the control that opened it (focus can still
 * be there). It is a capture-phase listener so the sheet closes before the
 * shell's own Escape handling; it never acts while the sheet is not open.
 */
export function goalSheetKeys(event) {
  if (!event || event.key !== 'Escape' || event.defaultPrevented) return false;
  const c = _goalCtx;
  if (!c || c.goalFormOpen !== true) return false;
  const t = event.target;
  const inSheet = t && typeof t.closest === 'function' && (t.closest('.goal-sheet') || t.closest('[data-action="goal-create-open"]'));
  const d = doc();
  const onBody = !t || (d && (t === d.body || t === d.documentElement));
  if (!inSheet && !onBody) return false;
  // R71: a layer above the sheet (a number menu, a confirm, Peek) keeps Escape.
  if (d && typeof d.querySelector === 'function' && layerAbove(d.querySelector('.goal-sheet'))) return false;
  event.preventDefault();
  if (typeof event.stopPropagation === 'function') event.stopPropagation();
  closeGoalSheet(c);
  return true;
}

let _goalKeysOn = false;
export function wireGoalSheetKeys() {
  const d = doc();
  if (_goalKeysOn || !d || typeof d.addEventListener !== 'function') return;
  _goalKeysOn = true;
  d.addEventListener('keydown', goalSheetKeys, true);
}

/** Test seam. */
export function goalSheetStateForTest() { return { opener: _goalOpener, ctx: _goalCtx }; }

// ═══════════════════════════════════════════════════════════════════════════
// U-20 · THE BOARD MECHANIC — runtime + the 18-verb delegated action set
// ═══════════════════════════════════════════════════════════════════════════
//
// PORTED FROM TODAY-REFINED.html PART 8 (:7691-7889, the mutations), PART 11
// (:8306-8420, the delegated dispatch) and PART 12 (:8425-8460, boot + repack).
//
// ── WHY THE BOARD'S STATE IS MODULE STATE ──────────────────────────────────
// A board is not a view-model. It is the OWNER'S ARRANGEMENT, persisted in
// `localStorage` and reloaded per workspace — the same relationship the
// artifact has between `state.items` and `today.boards.v1`. Putting it on the
// shared app `state` would make it a thing route loading can clear, and a
// route load must never be able to lose an arrangement. The read-model VM
// (`state.today`) stays exactly where it is; the two are joined only at render.
//
// ── WHY THE BOARD RE-RENDERS ITSELF ────────────────────────────────────────
// `app.js` swaps `#app.innerHTML` wholesale, which destroys node identity —
// and FLIP, the drag clone's flight, the drop flash and the keyboard carry all
// require the SAME nodes to survive a mutation. So every board mutation patches
// the board's own subtree in place through `flip()`, and the screen's full
// render is reserved for route/data changes. That is the same split the
// chart island already uses, applied to a surface that owns its own geometry.
//
// ── THE ESCAPE UNWIND LADDER, IN THIS EXACT ORDER (W1c) ────────────────────
//     config sheet > popover > keyboard carry > pointer drag > edit mode >
//     nothing
// The sheet goes first because it is the only one of these that OWNS FOCUS. A
// reason popover opened from inside it is anchored to a chip the sheet is about
// to remove, so it is dismissed with it rather than left pointing at a node
// that no longer exists. The workspace menu has its OWN keydown handler so
// closing it never also exits edit mode.

import {
  registerWidget as _registerWidget, getWidget, visibleTpls, canAdd as _canAdd,
  makeItem, normalizeCfg, defaultBoard, indexOfIid, itemOf as _itemOf, hasTpl as _hasTpl,
  defaultSizeOf,
  cloneItems as _cloneItems, titleOfItem as _titleOfItem, cfgOptLabel, renderBoardHTML,
  knobOptions, defStr, seq as _seq, setSeq as _setSeq,
  widgetLoadPlan, trayLoadPlan, widgetHTML, viewPartition, viewLayoutKey,
} from './board.js';
import { colsNow, pack } from './pack.js';
import {
  CHROMES, DEFAULT_CHROME, emptyBoardsRecord, readBoardsRecord, persistBoards,
  readLegacyBoard, readWorkspaceId, saveWorkspaceId, readTasks, saveTasks,
  boardsKeyHeld, UNREADABLE_BOARDS_SENTENCE,
} from './persistence.js';
import {
  migrateLegacyBoard, migrateBoardLayout, boardStateFor, toStored,
  migWarn, migWarnings, setMigWarnings, clearMigWarnings, DESK_SENTENCE,
} from './migration.js';
import {
  setWorkspaces, workspaces as _workspaces, activeWorkspaceId, activeWorkspaceName,
  setActiveWorkspace, firstWorkspaceId, switchAnnouncement, workspaceById,
} from './workspace.js';
import { renderDockHTML, scalePreviews, dockCountText } from './dock.js';
import { sizeName } from './widget-copy.js';
import { cfgHTML, positionCfg, cfgAnchorState, cfgKeepFor, hideCfgBeak } from './cfg-sheet.js';
import { renderRailHTML } from './alarm-rail.js';
// The Start-here slot's renderer, for the settle-path patch below. view.js is a
// pure render module (lib/icons/board/dock/alarm-rail) and imports nothing from
// this file, so the edge is one-way and adds no cycle.
import { startHereSlotHTML, START_HERE_SLOT_ID, boardNoticeItemsHTML, BOARD_NOTICES_ID } from './view.js';
import { editControlsHTML, editHintHTML, WIDGETS_BAND_HEAD_ID, EDIT_HINT_ID } from './brief-view.js';
import { beginWhatChanged, whatChangedSlotHTML, WHAT_CHANGED_SLOT_ID } from './what-changed.js';
import { flip, bindBoardDrag, isDragging, cancelDrag } from './drag.js';
import {
  isCarrying, carriedOrder, cancelKeyMove, handleBoardKey,
} from './keymove.js';
import {
  initPopover, closePopover, isPopoverOpen, popoverWasOpenBefore,
  setPopoverContext, setPopoverSuppressed,
} from '../../components/popover.js';
// The board's click-to-source door (D-U20-1). The artifact assigns
// `location.href` because a mockup navigates between static pages; this app has
// exactly ONE navigation seam — router/index.js's navigateTo, which owns the
// REHOMED_ROUTES redirect, the shared clear block and the history push — so a
// source is a ROUTE and the door goes through it.
import { navigateTo } from '../../router/index.js';
// Side-effect import: registers this screen's four ⓘ content keys exactly once.
import './pop-keys.js';
// Side-effect import: the 26-template barrel. Must be imported before any board
// is resolved, because `boardStateFor` asks the registry whether a stored
// template id still exists — an empty registry would turn every stored card
// into an `unsupported-widget` placeholder.
import './widgets/index.js';

const BOARD = {
  ready: false,
  record: null, // the parsed `today.boards.v1`
  // true while the stored record could not be read and no change has been
  // made here: nothing writes it at launch (initBoard, T11). Memory only.
  keepStoredRecord: false,
  // Today WB I-2: the sentences that protect a stored board, drawn once on
  // the page above the board (view.js boardNoticesHTML). Memory only, for
  // this window: showing or dismissing one writes nothing to storage, so a
  // dismissal is not remembered past this session. `unreadable` lasts while
  // the stored record is kept as it is; `desk` is said on the launch whose
  // layout move added the desk tiles (the next launch reads it moved).
  notices: [],
  noticesDismissed: new Set(),
  items: [],
  chrome: DEFAULT_CHROME,
  editing: false,
  trayQuery: '',
  trayCat: 'All',
  // optimize-16 · U14: the gallery's per-template size pick ({ tpl: size }).
  // UI state only — never persisted; a fresh Customize opens at defaults.
  traySize: {},
  cfgFor: null,
  cfgFocus: null,
  // B118 · the cfg sheet's disclosure state. `cfgExpand` is per-knob and lives
  // only as long as the sheet is open; `cfgKeep` is the FROZEN visible window
  // computed once per open, so toggling a chip can never make another chip in
  // the same row appear or vanish under the pointer.
  cfgExpand: {},
  cfgKeep: {},
  // 1.9 Plan D Task 2: the board's own undo (`undo`, `undoSnap`, `undoTimer`,
  // a 9 s single slot) is gone. Each change pushes one entry onto the app's
  // undo stack instead; see BOARD UNDO below.
  packed: null,
  lastCols: null,
  tasks: [],
  // C2 · the task field's half-typed value. It lives on BOARD and not in the
  // DOM because `rerenderBoard()` rebuilds the card wholesale and would
  // otherwise throw away half-typed text every time something else on the
  // board re-rendered.
  taskDraft: '',
  taskSeq: 0,
  // FR-7 · the widget data lane. `wdata` is the iid-keyed envelope map
  // (`{ phase, value, error, token }`), `vm` is the board's chrome VM (kept so
  // a widget `load()` can be handed the dataset date and workspace name it was
  // resolved for), `wsSeq` is the monotonic token generator.
  //
  // It lives on BOARD rather than on the screen VM for one mechanical reason:
  // `rerenderBoard()` is module-local and is handed no VM, so every in-place
  // board mutation would otherwise re-render the data-bearing cards empty.
  // `index.js` publishes THIS SAME OBJECT on `state.todayBoard.widgetData`, by
  // reference, so there is one map and it cannot drift from itself.
  wdata: Object.create(null),
  wdataWs: null,
  // The dock's OWN data lane, template-keyed (not iid-keyed like `wdata` —
  // the tray previews the template's default cfg, not a placed instance).
  // Populated by `loadTrayData()` on dock open, read by `dock.js`'s
  // `previewHTML` through `boardSnapshot().trayData` so the live-gallery
  // rule holds for data-bearing templates too: see dock.js's "DATA-BEARING
  // PREVIEWS" note.
  trayData: Object.create(null),
  vm: null,
  wsSeq: 0,
  // The layout signature the DOM currently shows (see PROGRESSIVE SETTLEMENT).
  // `null` means "nothing has painted a board yet", which forces the first
  // settle after a cold start down the safe re-render path.
  paintedLayout: null,
};

// ── DOM handles. Every one is looked up fresh: `#app.innerHTML` is replaced on
// every screen render, so a cached node is a node from two renders ago.
function doc() { return typeof document === 'undefined' ? null : document; }
function boardEl() { const d = doc(); return d ? d.getElementById('sa-board') : null; }
function dockEl() { const d = doc(); return d ? d.getElementById('dock') : null; }
function railEl() { const d = doc(); return d ? d.getElementById('sa-board-rail') : null; }
/**
 * ── B101 (POLISH ITER-1, L08, fix pass 2) · THE SHEET LIVES ON `<body>` ─────
 *
 * MEASURED at 1440×900 after the scroll-preservation half landed: `positionCfg`
 * computed `left:547px; top:238px` — correct viewport coordinates, inside the
 * window — and the sheet PAINTED at y=-777, i.e. one full viewport above the
 * top edge, invisible. 238 − 1015 = −777, and −1015 is exactly `.board-page`'s
 * offset inside the scrolled `.content`.
 *
 * `position: fixed` does not resolve against the viewport when an ancestor
 * establishes a containing block, and one does: `.view-wrap.view-enter` carries
 * `animation: viewin … both` (00-base.css), whose `both` fill mode leaves
 * `transform: translateY(0)` — an IDENTITY transform — applied forever after the
 * route-enter animation ends. An identity transform paints nothing and still
 * makes every `position: fixed` descendant resolve against that wrapper. The
 * sheet was therefore being placed in viewport coordinates and drawn in
 * scroller coordinates.
 *
 * The sheet is a TRANSIENT-PLANE surface (§1.4): it is summoned over the whole
 * canvas, it is placed in viewport coordinates, and it must not inherit the
 * clipping, stacking or containing-block accidents of whatever screen happens
 * to be mounted. Its own caret (`#cfgbeak`) is already a `<body>` sibling for
 * the same reason. So the node is ADOPTED into `<body>` the first time it is
 * asked for, rather than the transform being chased in the shell (that fix is
 * app-wide and is not this lane's file).
 *
 * `view.js` re-emits an empty `#cfg` on every board render, so this also
 * collapses duplicates: the body-level node is the live one, and any page-level
 * copy is removed. A duplicate id would otherwise shadow the open dialog —
 * `getElementById` returns the tree-order-first node, which is the page's.
 */
function cfgEl() {
  const d = doc();
  if (!d) return null;
  if (!d.body || typeof d.querySelectorAll !== 'function') return d.getElementById('cfg');
  const all = Array.prototype.slice.call(d.querySelectorAll('#cfg'));
  if (!all.length) return null;
  let el = null;
  for (let i = 0; i < all.length; i += 1) if (all[i].parentElement === d.body) el = all[i];
  if (!el) { el = all[0]; d.body.appendChild(el); }
  for (let i = 0; i < all.length; i += 1) {
    if (all[i] !== el && all[i].parentNode) all[i].parentNode.removeChild(all[i]);
  }
  return el;
}
function liveEl() { const d = doc(); return d ? d.getElementById('sa-board-live') : null; }

/** The polite live region. Every mutation on this board announces itself. */
function say(msg) {
  const el = liveEl();
  if (el) el.textContent = String(msg || '');
}

function currentCols() {
  const d = doc();
  const b = boardEl();
  return colsNow(
    d ? (d.documentElement.clientWidth || globalThis.innerWidth) : 0,
    b ? b.clientWidth : 0,
  );
}

// ── persistence ────────────────────────────────────────────────────────────

/**
 * saveBoard({ keepStoredBoard }) -> true when the board reached storage, false
 * when it did not. `keepStoredBoard` (initBoard only, 1.9 Plan D Today Task
 * 12): this workspace's stored value is not a board this code can read, so
 * the default is on screen and the stored value is left as it is; the
 * person's first change to the board is what replaces it.
 */
function saveBoard({ keepStoredBoard = false } = {}) {
  if (!BOARD.record) return false;
  const ws = activeWorkspaceId();
  if (!ws) return false;
  // A person's own change: from here on the record in memory is theirs, and
  // an unreadable stored record is replaced by it (initBoard, T11). The
  // sentence that said it was kept is taken down with it (Today WB I-2).
  const wasKept = BOARD.keepStoredRecord;
  BOARD.keepStoredRecord = false;
  if (wasKept) refreshBoardNotices();
  if (!keepStoredBoard) BOARD.record.boards[ws] = toStored(BOARD.items);
  // Chrome is BOARD state, and boards are per-workspace (W3): one artist
  // picking `tinted` must not restyle another artist's board. The top-level
  // value stays as the legacy fallback for records written before the map.
  BOARD.record.chromeBy = BOARD.record.chromeBy || {};
  BOARD.record.chromeBy[ws] = BOARD.chrome;
  BOARD.record.chrome = BOARD.chrome;
  BOARD.record.seq = _seq();
  BOARD.record.mig = migWarnings();
  return persistBoards(BOARD.record);
}

/**
 * invalidatePack() — drop the memoized pack so the next `boardSnapshot()`
 * re-packs against the CURRENT item set.
 *
 * ── W4 live finding (empty Today board), root cause and fix ────────────────
 * `boardSnapshot()` memoizes `pack()` and its cache key is the COLUMN COUNT
 * ALONE (`!BOARD.packed || BOARD.lastCols !== cols`). Nothing in that key
 * mentions the items, so any code path that REPLACES `BOARD.items` at an
 * unchanged column count silently keeps the previous set's geometry — and
 * `renderBoardHTML` walks `packed.placed`, not the items:
 *
 *   pack computed for 0 items, items then become 14  → `placed` is empty →
 *     the map produces the EMPTY STRING. The board area renders NOTHING: no
 *     cards, no typed-absent cards, and not the honest "this board has no
 *     widgets on it" state either, because that branch tests `items.length`,
 *     which is 14. Head and rail render normally, so the page looks correct
 *     apart from a void where the board is. That is precisely the shape of the
 *     live finding.
 *   pack computed for 14 items, items then become 1..13 → `list[i]` is
 *     `undefined` past the end and `widgetHTML` throws on `item.tpl`, taking
 *     the whole page render with it.
 *
 * `switchWorkspace()` already knew this and cleared `BOARD.lastCols` by hand
 * after swapping the items; `initBoard()` did not, and it is the path every
 * route load takes — including the one where the roster arrives EMPTY on the
 * first pass (no artist resolved ⇒ items `[]`, pack cached at zero) and
 * populated on a later one. One named helper now states the rule once, so a
 * future item-set swap cannot forget half of it.
 */
function invalidatePack() {
  BOARD.packed = null;
  BOARD.lastCols = null;
}

/**
 * initBoard(vm) — resolve this workspace's board. Idempotent per workspace.
 *
 * The FIRST workspace-aware load also runs the one-time legacy migration, and
 * runs it against the FIRST workspace's records, because the board being
 * migrated was arranged while looking at that artist's data — whichever
 * workspace this session happens to open in.
 */
export function initBoard(vm) {
  const artists = (vm && Array.isArray(vm.artists)) ? vm.artists : [];
  // A101 — THE ACTIVE WORKSPACE COMES FROM THE APPLICATION, NOT FROM THE BOARD.
  // `vm.activeArtistId` is the shell's live selection, threaded through
  // `loadTodayBoardVM(state.activeArtistId)`. The board's own `today.ws` key
  // stays as the fallback for a load that arrives with no app selection at all
  // (and `setWorkspaces` still falls to the first artist in declared order if
  // neither names an existing artist — the W8 boot rule is unchanged).
  //
  // What the board's private key still owns is LAYOUT: `BOARD.record.boards` is
  // keyed per workspace, so each artist keeps their own arrangement. What it
  // must never own again is WHICH artist is active — that is the tenant
  // boundary, and one screen resolving it privately is how the chrome came to
  // say one artist's name over another artist's numbers.
  const resolved = setWorkspaces(
    artists,
    (vm && vm.activeArtistId) || readWorkspaceId(),
  );
  // FR-7: the chrome VM is kept because a widget's `load()` is handed the
  // dataset date and workspace name it is reading FOR, not a wall clock.
  BOARD.vm = vm || null;
  // A DIFFERENT workspace invalidates the whole lane before anything renders.
  // One artist's release row under another artist's name is exactly the
  // cross-workspace leak W4 exists to close, and an envelope keyed by iid does
  // NOT protect against it: the iids survive the switch, the readings do not.
  if (BOARD.wdataWs !== (resolved || null)) resetWidgetData(resolved || null);
  if (!resolved) { BOARD.ready = true; BOARD.items = []; invalidatePack(); return; }

  // Whether this launch has something of its own to record: a record built
  // here (fresh, or carried from the legacy key) or moved by a layout
  // migration. A record read back unchanged is not written at launch.
  let recordMoved = false;
  if (!BOARD.record) {
    BOARD.notices = [];
    const stored = readBoardsRecord();
    // 1.9 Plan D, Today T11: something is stored under the boards key that
    // this build cannot read (it will not parse, `v` is not 1, it has no
    // `boards`, or the read threw). The default is shown, the stored value
    // is left byte for byte, and only a person's own change replaces it.
    BOARD.keepStoredRecord = !stored && boardsKeyHeld();
    if (stored) {
      BOARD.record = stored;
      _setSeq(stored.seq);
      setMigWarnings(stored.mig);
      const said = migWarnings().length;
      // B6 (F-10 residual) · the one-time collector-first reorder, for boards
      // written before that ruling existed. It runs HERE — on the record just
      // read from disk, before boardStateFor replays it — because it is a
      // migration of stored data, not of what happens to be on screen. It
      // touches only boards that are still exactly stock (see
      // migrateBoardLayout), and its own warning joins the record's ledger so
      // the owner can see what moved. `saveBoard()` at the end of this function
      // is what persists the stamp, so a reorder can only happen once.
      if (migrateBoardLayout(BOARD.record).changed) {
        BOARD.record.mig = migWarnings();
        recordMoved = true;
      }
      noteDeskMove(said);
    } else {
      BOARD.record = emptyBoardsRecord();
      clearMigWarnings();
      recordMoved = true;
      if (BOARD.keepStoredRecord) {
        migWarn(UNREADABLE_BOARDS_SENTENCE);
        addBoardNotice('unreadable', UNREADABLE_BOARDS_SENTENCE);
      }
      const said = migWarnings().length;
      const first = firstWorkspaceId();
      const mig = migrateLegacyBoard(readLegacyBoard(), activeWorkspaceName());
      if (mig && first) {
        // The legacy board has just become the first workspace's stored board.
        // It is still an OLD layout at this point: starting from
        // emptyBoardsRecord()'s current `lv` would certify it before the
        // collector-first reorder gets a chance to inspect it.  Leave the
        // layout stamp old until the same conservative migration used for an
        // already-written boards record has run.  That migration then moves
        // only a provably untouched stock legacy board; a customized legacy
        // board remains byte-for-byte in its chosen order and is honestly
        // stamped as assessed.
        BOARD.record.lv = 0;
        BOARD.record.boards[first] = mig.items;
        BOARD.record.chrome = mig.chrome;
        BOARD.record.chromeBy[first] = mig.chrome; // the legacy chrome was the first artist's
        if (migrateBoardLayout(BOARD.record, activeWorkspaceName()).changed) {
          BOARD.record.mig = migWarnings();
        }
      }
      noteDeskMove(said);
    }
  }

  // A stored value for this workspace that is not a board (a string, null,
  // an object): the default is shown and the stored value is not written over.
  const storedBoard = BOARD.record.boards ? BOARD.record.boards[resolved] : undefined;
  const unreadable = storedBoard !== undefined && !Array.isArray(storedBoard);
  const st = boardStateFor(BOARD.record, resolved, {
    firstWsId: firstWorkspaceId(),
    fallbackItems: defaultBoard(),
  });
  BOARD.items = st.items;
  BOARD.chrome = st.chrome;
  invalidatePack();
  BOARD.tasks = readTasks(resolved);
  seedTaskSeq(BOARD.tasks);
  BOARD.taskDraft = '';
  BOARD.ready = true;
  // A workspace booting its stock default gets that default RECORDED, so the
  // arrangement the owner then edits is the one they were shown, unless what
  // is stored for it could not be read (then it is left as it is).
  //
  // 1.9 Plan D, Today T11: a launch alone never rewrites what a person
  // stored. A stored board (readable or not) is never replaced by what load
  // made of it (a second copy of a single-instance tile dropped, a newer
  // build's tile turned into a placeholder, a cfg checked against a roster
  // not read yet); that is recomputed each launch and stored only on the
  // person's own first change. A record read back unchanged is not written
  // at all, and a record this build cannot read is never written at launch.
  const keepStoredBoard = unreadable || Array.isArray(storedBoard);
  if (BOARD.keepStoredRecord) return;
  if (keepStoredBoard && !recordMoved) return;
  saveBoard({ keepStoredBoard });
}

// ── the board's notices (Today WB I-2) ─────────────────────────────────────
//
// The ledger (`mig`) keeps every sentence with the record; nothing draws it.
// Two of its sentences must reach the person before anything replaces what
// they stored, so they are also drawn, once, in the page's notice place
// above the board (view.js boardNoticesHTML: a kit banner with one OK).
// Drawing or dismissing one never writes storage.

function addBoardNotice(key, text) {
  if (!BOARD.notices.some((n) => n.key === key)) BOARD.notices.push({ key, text });
}

// The v6 desk move said its sentence on this launch (the stored record, or
// the legacy board carried into one, was moved now): say it on the page.
function noteDeskMove(saidBefore) {
  if (migWarnings().slice(saidBefore).indexOf(DESK_SENTENCE) >= 0) addBoardNotice('desk', DESK_SENTENCE);
}

/** boardNotices() -> [{ key, text }] still to be shown this session. */
export function boardNotices() {
  return BOARD.notices.filter((n) => !BOARD.noticesDismissed.has(n.key)
    && (n.key !== 'unreadable' || BOARD.keepStoredRecord));
}

// Repaint the notice place in the page, if it is there. Focus that was on a
// notice moves to the next one, else to the page title.
function refreshBoardNotices() {
  const d = doc();
  const el = d ? d.getElementById(BOARD_NOTICES_ID) : null;
  if (!el) return;
  const hadFocus = typeof el.contains === 'function' && d.activeElement && el.contains(d.activeElement);
  const html = boardNoticeItemsHTML(boardNotices());
  if (!html) {
    const page = d.getElementById('sa-board-page');
    if (el.parentNode) el.parentNode.removeChild(el);
    const title = page && typeof page.querySelector === 'function' ? page.querySelector('.pa-title') : null;
    if (hadFocus && title) {
      if (!title.hasAttribute || !title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
      title.focus();
    }
    return;
  }
  el.innerHTML = html;
  const next = typeof el.querySelector === 'function' ? el.querySelector('[data-action="board-notice-dismiss"]') : null;
  if (hadFocus && next) next.focus();
}

function dismissBoardNotice(key) {
  if (!key) return;
  BOARD.noticesDismissed.add(String(key));
  refreshBoardNotices();
}

// ── the render surface ─────────────────────────────────────────────────────

/** boardSnapshot() — what `view.js` renders from. Read-only by contract. */
export function boardSnapshot() {
  const cols = currentCols();
  if (!BOARD.packed || BOARD.lastCols !== cols) {
    BOARD.packed = pack(BOARD.items, cols);
    BOARD.lastCols = cols;
  }
  return {
    ready: BOARD.ready,
    items: BOARD.items,
    packed: BOARD.packed,
    cols,
    chrome: BOARD.chrome,
    editing: BOARD.editing,
    trayQuery: BOARD.trayQuery,
    trayCat: BOARD.trayCat,
    traySize: BOARD.traySize,
    cfgFor: BOARD.cfgFor,
    tasks: BOARD.tasks,
    migWarnings: migWarnings(),
    // Today WB I-2: the sentences drawn above the board (memory only).
    notices: boardNotices(),
    // FR-7 · the iid-keyed data envelopes, BY REFERENCE. `view.js` forwards it
    // into `renderBoardHTML`'s opts, which is the same map `rerenderBoard()`
    // reads — one object, two render paths, no copy to fall out of date.
    data: BOARD.wdata,
    // The dock's own template-keyed lane (see BOARD.trayData above), also
    // by reference, read by `dock.js`'s `renderDockHTML`/`trayGroupsHTML`.
    trayData: BOARD.trayData,
  };
}

/** Re-render the board's own subtree in place (never through app.js). */
function rerenderBoard() {
  const b = boardEl();
  if (!b) return;
  const cols = currentCols();
  b.style.setProperty('--cols', cols);
  b.dataset.chrome = BOARD.chrome;
  BOARD.packed = pack(BOARD.items, cols);
  BOARD.lastCols = cols;
  b.innerHTML = renderBoardHTML(BOARD.items, BOARD.packed, {
    editing: BOARD.editing, cfgFor: BOARD.cfgFor, data: BOARD.wdata, cols,
  });
  const count = doc() ? doc().getElementById('bcount') : null;
  // B127: the header line is the BOARD's count only; the tray's counts live in
  // the search placeholder, which `rerenderDock()` re-renders on every add and
  // remove. Both spellings come from dock.js so they cannot drift apart.
  if (count) count.textContent = dockCountText(BOARD.items);
  // optimize-16: an in-place board render used to drop the header facts from
  // the popover context, so the status ⓘ opened "not reachable" after any
  // board mutation. The same three facts `mountBoard` hands over ride along.
  setPopoverContext(popContextFor(RAIL_VM));
  // The board on screen is now this layout — see notePainted()'s own note on
  // why both whole-board paint paths have to say so.
  notePainted();
  afterBoardPaint();
}

/**
 * afterCardPaint(node, item, patched) — a template's `afterPaint(node,
 * { patched })` hook (1.9 Plan D Task 4b: the hero's number roll and bar
 * move). `patched` is true for a one-card rerender (patchWidgetCard), false
 * for a whole board paint. A hook that throws never breaks the paint.
 */
function afterCardPaint(node, item, patched) {
  const def = item ? getWidget(item.tpl) : null;
  if (!node || !def || typeof def.afterPaint !== 'function') return;
  try { def.afterPaint(node, { patched }); } catch (_) { /* motion only */ }
}

// Live look 2: a template's `afterLayout(node)` runs after EVERY paint, edit
// mode included (the hero draws its bars at its plane's size; that is layout,
// not motion, so edit mode needs it too). It never throws into the paint.
function afterCardLayout(node, item) {
  const def = item ? getWidget(item.tpl) : null;
  if (!node || !def || typeof def.afterLayout !== 'function') return;
  try { def.afterLayout(node); } catch (_) { /* layout only */ }
}

function afterBoardPaint() {
  const all = Array.isArray(BOARD.items) ? BOARD.items : [];
  for (let i = 0; i < all.length; i += 1) afterCardLayout(cardNode(all[i].iid), all[i]);
  if (BOARD.editing) return;
  const items = Array.isArray(BOARD.items) ? BOARD.items : [];
  for (let i = 0; i < items.length; i += 1) {
    const def = getWidget(items[i].tpl);
    if (def && typeof def.afterPaint === 'function') afterCardPaint(cardNode(items[i].iid), items[i], false);
  }
}

/**
 * rerenderDock() — MOUNT, replace, or UNMOUNT the editor rail.
 *
 * ── A100 (owner defect D1) · THE MOUNT GAP, AND WHY IT WAS INVISIBLE ────────
 * `view.js` emits the dock only inside a FULL PAGE RENDER, gated on
 * `editing ? renderDockHTML(board) : ''` — i.e. only when `BOARD.editing` was
 * already true at render time. `setEditing()` flips that flag and calls this
 * function, and this function used to be REPLACE-ONLY: `if (!d || !d.parentNode)
 * return;`. With no `#dock` in the document there was nothing to replace, so it
 * was a permanent no-op, and `#dock` could only ever appear if some OTHER cause
 * forced a whole page render while edit mode happened to already be on.
 *
 * The net effect was that Customize entered a half-present edit mode: cards got
 * their grips, size chips and ✕, but the entire 320px rail was absent — no tray
 * (25/26 templates), no category chips, no search, no board-style switcher, no
 * Reset, no Undo bar, no `#bcount`. Nine of the board's registered verbs had no
 * affordance at all. The dock BUILDER was complete the whole time; nothing ever
 * inserted it.
 *
 * So this function now owns the dock's whole lifecycle, and `setEditing()` stays
 * the only writer of the flag:
 *   editing && no #dock   → BUILD and append it to the board wrap
 *   editing && #dock      → replace in place (what it always did)
 *   !editing && #dock     → REMOVE it, so Done unmounts the rail
 * No full-page render is involved in any branch — the board has always
 * re-rendered its own subtree in place, and the dock is now held to the same
 * rule rather than depending on app.js happening to repaint the screen.
 *
 * The host is the `.board-wrap` that `view.js` builds, resolved as the board
 * element's own parent so the two nodes are always siblings in the order the
 * artifact draws them (grid first, rail after).
 */
/**
 * rerenderBandHead() — replace the page head's edit controls (and the
 * keyboard hint under it) in place. Task 13: they sit in the page head now.
 *
 * 2026-09-27 optimize-16 edit-mode: the head's markup now DIFFERS by editing
 * state (view mode's one-line "Edit Widgets" row vs. edit mode's Editing
 * pill + Restore defaults + Done + kbd hint), so toggling edit mode has to
 * rebuild it (1.9 Plan D Task 2: its inline undo toast is gone; the kit's
 * Undo toast from core/toast.js says each change now) — `setEditing` used to
 * patch `#editbtn`'s text/class in place because the two states used to be
 * the SAME markup with one button relabelled; that shortcut cannot survive
 * two states with different shapes. `outerHTML`-by-id keeps this a small,
 * targeted patch rather than a fresh full-page render (island discipline —
 * see the `rerenderDock`/`rerenderBoard` siblings this mirrors).
 */
function rerenderBandHead() {
  const d = doc();
  if (!d) return;
  const el = d.getElementById(WIDGETS_BAND_HEAD_ID);
  if (!el) return;
  el.outerHTML = editControlsHTML(BOARD.editing);
  const hint = d.getElementById(EDIT_HINT_ID);
  if (hint) hint.outerHTML = editHintHTML(BOARD.editing);
}

function rerenderDock() {
  const d = doc();
  if (!d) return;
  const existing = dockEl();

  if (!BOARD.editing) {
    if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
    return;
  }

  const host = existing && existing.parentNode
    ? existing.parentNode
    : (boardEl() && boardEl().parentNode) || d.querySelector('.board-wrap');
  if (!host) return;

  // SCROLL KEEP (scroll-reset census 2026-08-24): this replaceChild rebuilds
  // the whole dock, so add/remove/chip/search threw the tray list back to the
  // top. Same local idiom as the config-open keepTop above; clamped.
  const prevScroll = existing && typeof existing.querySelector === 'function'
    ? existing.querySelector('.dscroll') : null;
  const keepTop = prevScroll ? (prevScroll.scrollTop || 0) : 0;

  const wrap = d.createElement('div');
  wrap.innerHTML = renderDockHTML(boardSnapshot());
  const fresh = wrap.firstElementChild;
  if (!fresh) return;
  if (existing && existing.parentNode) host.replaceChild(fresh, existing);
  else host.appendChild(fresh);
  if (keepTop > 0 && typeof fresh.querySelector === 'function') {
    const next = fresh.querySelector('.dscroll');
    if (next) {
      const max = Math.max(0, (next.scrollHeight || 0) - (next.clientHeight || 0));
      next.scrollTop = max ? Math.min(keepTop, max) : keepTop;
    }
  }
  // The tray previews are `transform: scale`d against their measured box, so
  // they can only be sized once the rail is actually in the document.
  scalePreviews(d);
  fitDock();
  // The rail (and `#tray` inside it) was just replaced, so the tray's drag
  // binding went with the old node: the first bind in `setEditing` is lost as
  // soon as the tray data batch lands and re-renders the dock. Rebind here so
  // a gallery row is a drag source for as long as the rail is mounted
  // (`bindBoardDrag` is idempotent for the board and stamps the new tray).
  const bd = boardEl();
  if (bd) bindBoardDrag(bd, boardApi);
}

/**
 * ── B108 (POLISH ITER-1, L08) · THE DOCK'S HEIGHT IS THE SPACE IT HAS ──────
 *
 * MEASURED at 1440×900: the dock's own rect was {y:248, h:804} → bottom 1052
 * against an innerHeight of 900. 152px of a 320px rail — its footer (Reset
 * layout / Done), its bottom border and the whole tail of its inner scrollbar —
 * were drawn below the window edge. §3: "nothing critical at the window bottom
 * edge".
 *
 * The stylesheet could not have got this right on its own. `.dock` is
 * `position: sticky; top: var(--chrome-h)`, so its top is its STATIC position
 * (248, under the page header and alarm rail) until the board scrolls far
 * enough to peel it up to the chrome (54). A `calc(100vh - 96px)` max-height is
 * therefore correct only in the stuck state and 152px too tall in the resting
 * one, and no CSS length can name "wherever this element currently is".
 *
 * So the one number CSS cannot compute is measured here and published as
 * `--dock-avail`; the stylesheet still owns the rule that consumes it. Height
 * does not feed back into the top (the rail is `align-self: start` in a grid
 * row it does not size), so this cannot oscillate. The floor keeps the panel
 * usable on a short window — below it the dock scrolls with the page, which is
 * the same accommodation the <1100px branch already makes.
 */
function fitDock() {
  const el = dockEl();
  if (!el || typeof el.getBoundingClientRect !== 'function') return;
  const vh = globalThis.innerHeight || 0;
  if (!vh) return;
  const gutter = 16; // --space-4, the shell's gutter step
  const top = Math.round(el.getBoundingClientRect().top);
  const avail = Math.max(320, Math.round(vh - top - gutter));
  el.style.setProperty('--dock-avail', avail + 'px');
}

function rerenderRail(vm) {
  const r = railEl();
  if (r) r.innerHTML = renderRailHTML(vm || null, BOARD.items);
}

// ── FR-7 · THE WIDGET DATA LANE ────────────────────────────────────────────
//
// The seam the two parked template batches asked for, resolved by Fable ruling
// FR-7. `board.js` §2b holds the CONTRACT; this block is its only runtime.
//
// The whole lane is four rules:
//   1. A placed instance whose template declares `load()` gets an ENVELOPE,
//      keyed by its iid, before anything renders. No envelope ⇒ the template is
//      called with two arguments, unchanged (board.js `renderBody`).
//   2. Loads run through `Promise.allSettled`. One widget's rejection becomes
//      that widget's typed error and NOTHING ELSE — it can never sink the board
//      or the route's `load()`.
//   3. A resolution paints only if it is still the answer to the question that
//      was asked: the envelope carries a monotonic `token`, and a reply whose
//      token no longer matches the envelope in the map is dropped. That is what
//      makes a cfg change mid-flight, or a workspace switch mid-flight, safe.
//   4. The route's `load()` AWAITS the batch, so the board's first paint
//      already has its data. Repaints exist for the mid-session mutations that
//      change what a widget is asking (add · cfgset · reset · undo · workspace
//      switch) — never for the first render.
//
// A size cycle is deliberately NOT in that list: `load()` is handed `cfg`, not
// `size`, so cycling a card's size cannot change what it read. Its envelope
// survives, and the card re-renders from the reading it already has.

/**
 * Wipe the lane and re-key it to a workspace. Every in-flight reply is orphaned:
 * its envelope is gone, so `runWidgetLoad`'s token check drops it.
 *
 * CLEARED IN PLACE, never replaced. `index.js` publishes this exact object on
 * `state.todayBoard.widgetData` and `boardSnapshot()` publishes it as `.data`;
 * swapping in a fresh object would leave both of those holding a dead map until
 * the next route load re-published — which is precisely the drift this seam
 * claims cannot happen. One object for the life of the screen.
 */
function resetWidgetData(wsId) {
  const held = Object.keys(BOARD.wdata);
  for (let i = 0; i < held.length; i += 1) delete BOARD.wdata[held[i]];
  // release-18 insights: another artist's last reading is never shown stale.
  LAST_READY.clear();
  READ_REV.clear();
  // The dock's own lane is keyed by TEMPLATE, not workspace, but its cached
  // readings are still scoped to whichever artist was active when `load()`
  // ran — a workspace switch invalidates them exactly like the board's own
  // `wdata`, or the tray would keep previewing the PREVIOUS artist's figures.
  const heldTray = Object.keys(BOARD.trayData);
  for (let i = 0; i < heldTray.length; i += 1) delete BOARD.trayData[heldTray[i]];
  BOARD.wdataWs = wsId === undefined ? BOARD.wdataWs : wsId;
}

/**
 * loadContext(entryPlan) → the `api` argument handed to a template's `load()`.
 *
 * SCOPE, not a bridge. A widget template is a view file, so it calls an
 * existing adapter and takes only its scope from here — `window.api` is not on
 * this object and is not meant to be reachable through it.
 */
function loadContext(plan) {
  const wsId = activeWorkspaceId() || null;
  const vm = BOARD.vm;
  return {
    accountId: wsId,
    workspaceId: wsId,
    workspaceName: activeWorkspaceName() || (vm && vm.workspaceName) || null,
    datasetDate: (vm && vm.datasetDate) || null,
    iid: plan.iid,
    size: plan.size,
    item: plan.item,
  };
}

/**
 * loadTrayData() — the dock's own read batch, one entry per TEMPLATE (see
 * `trayLoadPlan` in board.js). Fired when the dock opens (`setEditing(true)`)
 * so the live gallery can show every data-bearing template's REAL reading —
 * reuses each template's own `load()`, no new IPC.
 *
 * Cached for the life of the screen: a template already 'ready' or already
 * 'loading' is skipped, so reopening the dock never re-fires a read that has
 * already answered (the tray previews the TEMPLATE's default cfg, which
 * cannot change between opens the way a placed instance's cfg can). A
 * template's `load()` throwing synchronously is caught the same way
 * `runWidgetLoad` catches it — `Promise.resolve().then(...)` turns it into an
 * ordinary rejection rather than one bad template's read throwing through the
 * dock's paint.
 */
function loadTrayData() {
  const plans = trayLoadPlan();
  for (let i = 0; i < plans.length; i += 1) {
    const plan = plans[i];
    const cur = BOARD.trayData[plan.tpl];
    if (cur && (cur.phase === 'ready' || cur.phase === 'loading')) continue;
    BOARD.trayData[plan.tpl] = { phase: 'loading', value: null, error: null };
    Promise.resolve()
      .then(() => plan.def.load(plan.cfg, trayLoadContext(plan)))
      .then((value) => {
        BOARD.trayData[plan.tpl] = { phase: 'ready', value: value === undefined ? null : value, error: null };
        // Only the OPEN dock is worth repainting for — a reply that lands
        // after the owner closed edit mode has nothing to patch.
        if (BOARD.editing) rerenderDock();
      })
      .catch((err) => {
        BOARD.trayData[plan.tpl] = {
          phase: 'error', value: null,
          error: String((err && err.message) || err || 'unknown error'),
        };
        if (BOARD.editing) rerenderDock();
      });
  }
}

/**
 * trayLoadContext(plan) → the `api` argument handed to a TEMPLATE's `load()`
 * from the dock. Same scope as `loadContext` (board scope, never a bridge),
 * minus the per-instance facts (`iid`/`size`/`item`) a template preview does
 * not have — a probe is not a placed card.
 */
function trayLoadContext(plan) {
  const wsId = activeWorkspaceId() || null;
  const vm = BOARD.vm;
  return {
    accountId: wsId,
    workspaceId: wsId,
    workspaceName: activeWorkspaceName() || (vm && vm.workspaceName) || null,
    datasetDate: (vm && vm.datasetDate) || null,
    iid: null,
    size: defaultSizeOf(plan.def),
    item: null,
  };
}

// ── KEEP THE LAST NUMBERS DURING A RE-READ (release-18 insights, 2026-10-26)
//
// Apple's widget rule (owner research guide): never hide data the owner has
// already seen behind a placeholder while it refreshes. `LAST_READY` remembers
// each instance's last SUCCESSFUL reading. When the same instance is read again
// — a cross-screen invalidation (`invalidateWidgetsByTemplate`: same question,
// newer answer) — its `loading` envelope carries that reading as `last`, and
// board.js `renderBody` draws it under a quiet stale marker instead of the
// loading face. The shared loading face (a static geometry, never a shimmer)
// is now only for a card that has never loaded.
//
// Cleared where the QUESTION changes, so a stale number can never sit under a
// new label: a workspace switch (`resetWidgetData`) and a cfg change
// (`invalidateWidgetData`). The first read of a card carries no `last`, so its
// envelope is byte-identical to before.
const LAST_READY = new Map();

// ── RE-READ AFTER A STORE CHANGE (release-18 insights, fix round 1) ─────────
//
// `syncWidgetData()` never re-reads an instance that already holds a reading —
// that is what makes it safe after every board mutation. But a sweep, a team
// sync edition, a streaming capture or an import CHANGES the store under every
// card, and Today's route reload (the scrape-boundary reload in app.js, the
// manual `today-refresh`, a return to Today) used to leave every data card on
// its old reading with no marker at all.
//
// `STORE_REV` counts store changes: the data-epoch bumps whose reason is a
// store push (never a gesture — a click bumps the epoch conservatively, and
// re-reading a dozen cards after every click would be churn), plus the manual
// refresh. `READ_REV` remembers the revision each instance's reading was taken
// at. The ROUTE LOAD (`beginWidgetData`) re-reads every settled instance whose
// revision is behind; `runWidgetLoad` hands it its last reading, so the card
// keeps its numbers under the quiet stale marker until the new read lands.
// Board mutations (`syncWidgetData` without `revalidate`) are unchanged.
// Local store reads only — nothing here collects.
const STORE_REASONS = new Set(['activity', 'import', 'sync', 'team', 'capture']);
let STORE_REV = 0;
const READ_REV = new Map();
onDataEpoch((_epoch, reason) => { if (STORE_REASONS.has(String(reason))) STORE_REV += 1; });

/** Mark every card's reading as behind the store (the manual refresh). */
export function markWidgetDataStale() { STORE_REV += 1; return STORE_REV; }

/**
 * revalidateBoardNow() — fix round 2: a team edition was APPLIED while Today is
 * open (a Viewer Mac receiving the writer's numbers). app.js only repaints on
 * an edition, so without this the cards kept the old numbers, unmarked, until
 * the owner left Today and came back. Every card is marked behind the store
 * and the settled ones re-read now, each keeping its last numbers under the
 * stale marker until its new reading lands (progressive settlement patches the
 * card). No board mounted, edit mode or a drag in progress → only marked; the
 * next route load re-reads. Local store reads only — nothing here collects.
 * → true when re-reads started.
 */
export function revalidateBoardNow() {
  markWidgetDataStale();
  if (!boardEl() || BOARD.editing || isDragging()) return false;
  syncWidgetData({ progressive: true, revalidate: true });
  rerenderBoard();
  return true;
}

/** Test/debug seam: is this instance's reading behind the store? */
export function widgetReadingBehind(iid) {
  return READ_REV.has(iid) && READ_REV.get(iid) !== STORE_REV;
}

/**
 * runWidgetLoad(plan) — one template's read, wrapped so it can only ever settle
 * INTO the map. `Promise.resolve().then(...)` so a `load()` that throws
 * SYNCHRONOUSLY is a rejection like any other rather than an exception thrown
 * through the batch.
 */
function runWidgetLoad(plan, onSettle) {
  const token = (BOARD.wsSeq += 1);
  // The revision this read answers for — taken at the START, so a store change
  // that lands while the read is in flight leaves it behind (re-read next load).
  READ_REV.set(plan.iid, STORE_REV);
  BOARD.wdata[plan.iid] = LAST_READY.has(plan.iid)
    ? { phase: 'loading', value: null, error: null, token, last: LAST_READY.get(plan.iid) }
    : { phase: 'loading', value: null, error: null, token };
  const settled = () => { if (typeof onSettle === 'function') onSettle(plan.iid); };
  return Promise.resolve()
    .then(() => plan.def.load(plan.cfg, loadContext(plan)))
    .then((value) => {
      const cur = BOARD.wdata[plan.iid];
      if (!cur || cur.token !== token) return; // superseded, or the lane was wiped
      BOARD.wdata[plan.iid] = { phase: 'ready', value: value === undefined ? null : value, error: null, token };
      LAST_READY.set(plan.iid, BOARD.wdata[plan.iid].value);
      settled();
    })
    .catch((err) => {
      const cur = BOARD.wdata[plan.iid];
      if (!cur || cur.token !== token) return;
      // The message is kept as the widget's own reason. It is rendered through
      // U-09's envelope, which escapes it (`pr()`), so an adapter's error text
      // is never a markup vector.
      BOARD.wdata[plan.iid] = {
        phase: 'error', value: null, token,
        error: String((err && err.message) || err || 'unknown error'),
      };
      settled();
    });
}

// ── PROGRESSIVE SETTLEMENT (perf/first-paint unit, 2026-08-31) ─────────────
//
// THE DEFECT THIS EXISTS TO KILL. Today's route `load()` awaited the ENTIRE
// widget batch — `Promise.allSettled` over the fourteen-card default layout —
// before app.js was allowed to paint anything at all. Boot's own
// `await loadRouteData()` sits in front of the first `render()`, so the app's
// FIRST PAINT inherited the latency of the single slowest widget on the board.
// One widget waiting on a cold discography read held the entire window blank,
// including the chrome, which has no dependency on any of it.
//
// THE SHAPE OF THE FIX, and the rule it obeys. The route's load kicks the batch
// off and returns; the shell and the board paint IMMEDIATELY with every
// data-bearing card in its own grid slot drawing the shared typed loading state
// (board.js `renderBody` → `loadingState`; the 'settling' availability class it
// needed is documented in board.js §2c). Each read then settles into ITS OWN
// card and nothing else:
//
//   · IN-PLACE PATCH — the common case. The card's availability stays servable
//     ('settling' → 'live'/'empty'), so the packer's answer is unchanged and
//     the ONE `<section class="wcard">` node is replaced with its re-rendered
//     self. No board rebuild, no `rerenderBoard()`, and — the point of the unit
//     — no `requestRender()`, no route-level commit, no full-app render. This
//     is the same leaf-patch doctrine `cover-slots.js` already established for
//     covers, applied at the card boundary instead of the fragment boundary.
//   · BOARD RELAYOUT — only when a settle CHANGES which cards the packer was
//     given, i.e. a read that failed or answered `read:false` and must leave
//     the grid for the parked strip. That is a genuine repack, so it goes
//     through the board's own in-place `rerenderBoard()` — the board subtree,
//     never the route host.
//
// COALESCING. Settles are collected and flushed once per animation frame, so a
// batch that lands together pays for one flush (and, when a relayout is needed,
// ONE `rerenderBoard()` rather than one per failure). Without rAF — node:test,
// a headless shim — the flush runs synchronously, exactly as
// `render-regions.js`'s `scheduleCommit` degrades.
const _settled = new Set();
let _settleFrame = null;

/**
 * layoutSignature() — what the packer was given, as a comparable string.
 *
 * A settle can only require a repack if it changed this. Edit mode packs over
 * EVERY placed item regardless of availability (see `renderBoardHTML`'s editing
 * branch), so its signature deliberately ignores availability: a card settling
 * while the owner is arranging the board never moves anything.
 */
function layoutSignature() {
  const cols = currentCols();
  const items = Array.isArray(BOARD.items) ? BOARD.items : [];
  const head = (BOARD.editing ? 'e' : 'v') + ':' + cols + ':';
  if (BOARD.editing) return head + items.map((it) => it.iid).join(',');
  const opts = { editing: false, cfgFor: BOARD.cfgFor, data: BOARD.wdata, cols };
  // optimize-16: the view-mode packer is given the GRID cards only; a card
  // that settles into (or out of) the quiet row changes the layout exactly as
  // a card leaving for the parked strip does, so the key names all three.
  return head + viewLayoutKey(items, opts);
}

/**
 * notePainted() — record the layout the DOM currently shows.
 *
 * Called by every path that puts a whole board on the page: `rerenderBoard()`
 * (the in-place subtree render) and `mountBoard()` (the island adopt hook,
 * which runs immediately after each full-page render — see index.js). Without
 * the second call site a settle arriving after a route render would compare
 * against a signature from two boards ago and repack for nothing.
 */
function notePainted() {
  BOARD.paintedLayout = layoutSignature();
}

/** The one card node, addressed the way everything else on this board is. */
function cardNode(iid) {
  const b = boardEl();
  if (!b || typeof b.querySelector !== 'function') return null;
  const sel = 'section.wcard[data-wid="' + String(iid).replace(/["\\]/g, '\\$&') + '"]';
  try { return b.querySelector(sel); } catch (_) { return null; }
}

/**
 * patchWidgetCard(iid) → true when the one card was rewritten.
 *
 * Re-runs the SAME `widgetHTML` the board render uses, against the same item,
 * the same grid position and the same envelope map, so a patched card is
 * byte-identical to the card a full board render would have produced. The
 * position is recomputed from the live packing rather than remembered: an
 * in-place patch only ever runs when the signature says the packing did not
 * change, so recomputing it is both cheap and self-checking.
 */
function patchWidgetCard(iid) {
  const node = cardNode(iid);
  if (!node) return false;
  const item = _itemOf(BOARD.items, iid);
  if (!item) return false;
  const cols = currentCols();
  const opts = {
    editing: BOARD.editing, cfgFor: BOARD.cfgFor, data: BOARD.wdata, cols,
  };
  const packedOver = BOARD.editing
    ? (Array.isArray(BOARD.items) ? BOARD.items : [])
    : viewPartition(Array.isArray(BOARD.items) ? BOARD.items : [], opts).grid.map((g) => g.item);
  const idx = packedOver.findIndex((it) => it.iid === iid);
  if (idx < 0) return false;
  const placed = pack(packedOver, cols).placed;
  const p = placed[idx];
  if (!p) return false;
  const html = widgetHTML(item, p, opts);
  if (!html) return false;
  try { node.outerHTML = html; } catch (_) { return false; }
  afterCardLayout(cardNode(iid), item);
  if (!BOARD.editing) afterCardPaint(cardNode(iid), item, true);
  return true;
}

/**
 * patchStartHereSlot() → true when the strip's slot was rewritten.
 *
 * THE STRIP LIVES OUTSIDE THE BOARD, AND ITS ANSWER CHANGES AT FINAL-SETTLE.
 * `startHereStripHTML` judges SETTLED cards only and says nothing while any
 * read is in flight (view.js's own note), so the strip is necessarily absent
 * during settlement and its real verdict — cold profile or healthy board — is
 * only knowable once the last envelope lands. Neither `patchWidgetCard` (which
 * addresses one `section.wcard` INSIDE `#sa-board`) nor `rerenderBoard` (which
 * rewrites `#sa-board`'s innerHTML) can reach it: the strip is a sibling of
 * `.board-wrap`, not a descendant of the board.
 *
 * So the settle path patches the strip's own slot node and nothing else. This
 * is the leaf-patch doctrine applied a second time, at the strip boundary — a
 * bounded write to ONE node, no `requestRender()`, no route-level commit, no
 * full-app render. The HTML comes from `startHereSlotHTML`, the same renderer
 * the full page render calls, exactly as `patchWidgetCard` re-runs `widgetHTML`
 * rather than spelling a card a second way.
 */
function patchStartHereSlot() {
  const d = doc();
  const slot = d && typeof d.getElementById === 'function'
    ? d.getElementById(START_HERE_SLOT_ID)
    : null;
  if (!slot) return false;
  const next = startHereSlotHTML(BOARD.items, boardSnapshot(), BOARD.editing);
  try { slot.outerHTML = next; } catch (_) { return false; }
  return true;
}

/**
 * flushSettled() — one pass over the cards that landed in this frame.
 *
 * The signature is compared ONCE for the whole batch, not per card: if any of
 * them changed the packing, every card's position may have moved and the only
 * honest answer is the board's own re-render.
 *
 * The Start-here slot is repainted on BOTH branches, once per flush, because
 * the strip is outside `#sa-board` and so neither branch would otherwise touch
 * it (see `patchStartHereSlot`).
 */
function flushSettled() {
  _settleFrame = null;
  const ids = Array.from(_settled);
  _settled.clear();
  if (!ids.length) return;
  if (!boardEl()) return; // the screen left; the next render paints the truth
  if (layoutSignature() !== BOARD.paintedLayout) {
    rerenderBoard();
    patchStartHereSlot();
    return;
  }
  for (let i = 0; i < ids.length; i += 1) patchWidgetCard(ids[i]);
  patchStartHereSlot();
}

function scheduleSettleFlush() {
  if (_settleFrame !== null) return;
  if (typeof requestAnimationFrame !== 'function') { flushSettled(); return; }
  _settleFrame = requestAnimationFrame(flushSettled);
}

function noteWidgetSettled(iid) {
  _settled.add(iid);
  scheduleSettleFlush();
}

/**
 * noteLaneRepainted() — optimize-16. The four templates that own a private
 * lane (movement, latest-posts, collector-health, team-integrity) repaint their
 * OWN card bodies when that lane lands, outside the FR-7 settle path. With the
 * quiet row, a lane landing can move a card into or out of the grid — and a
 * card sitting in the quiet row has no body node to repaint at all. So each of
 * them calls this after its repaint: when the view-mode layout the DOM shows is
 * no longer the one the data implies, the board re-renders in place (never the
 * route). A no-op in edit mode and when nothing moved.
 */
/**
 * repaintWidgetsByTemplate(tpls) — rerender the placed cards of these
 * templates in place, through the settle path (one flush per frame). For a
 * read that lands outside a card's own load, such as Today's calendar marker
 * prime (Task 4b), which the hero's bars peek.
 */
export function repaintWidgetsByTemplate(tpls) {
  const want = new Set(Array.isArray(tpls) ? tpls : [tpls]);
  const items = Array.isArray(BOARD.items) ? BOARD.items : [];
  for (let i = 0; i < items.length; i += 1) if (want.has(items[i].tpl)) noteWidgetSettled(items[i].iid);
}

export function noteLaneRepainted() {
  if (!boardEl() || BOARD.editing) return;
  if (layoutSignature() === BOARD.paintedLayout) return;
  rerenderBoard();
}

/**
 * Test seam: say "a whole board just painted, and this is the layout it shows".
 *
 * The two production callers are `mountBoard()` (after a full-page render) and
 * `rerenderBoard()` (after an in-place subtree render); a test that wants to
 * exercise the settle path without mounting the real board's popovers, drag
 * bindings and preview measurement uses this instead. It is the SAME call those
 * two make — `notePainted()` — not a second implementation of it.
 */
export function _notePaintedForTest() {
  notePainted();
  return BOARD.paintedLayout;
}

/** Test seam: drop any armed frame and the pending set. */
export function _resetSettlementForTest() {
  if (_settleFrame !== null && typeof cancelAnimationFrame === 'function') {
    try { cancelAnimationFrame(_settleFrame); } catch (_) { /* shim without cancel */ }
  }
  _settleFrame = null;
  _settled.clear();
  BOARD.paintedLayout = null;
}

/**
 * syncWidgetData(opts) → Promise, resolved when this batch has settled.
 *
 * Reconciles the lane against the board AS IT IS NOW: drops envelopes for
 * instances that are no longer placed, opens one for every placed instance that
 * declares `load()` and does not have one, and runs exactly those. An instance
 * that already holds a reading is NOT re-read — that is what makes this safe to
 * call after every mutation.
 *
 * TWO PHASES, and the split matters at every call site:
 *   · SYNCHRONOUS prologue — prune, open a `loading` envelope for each new
 *     instance, kick the reads off. It has already run by the time this
 *     function returns, so the caller's OWN `rerenderBoard()` (inside its
 *     `flip`) paints the loading face. That is why this never repaints
 *     immediately itself: doing so would destroy the FLIP transforms `flip()`
 *     has just set on the moving cards and kill the mutation's animation.
 *   · `opts.repaint` — the SETTLE repaint, when the batch has landed.
 * Callers on the route's `load()` path pass nothing: the render that follows
 * the load is the paint.
 */
function syncWidgetData({ repaint = false, progressive = false, revalidate = false } = {}) {
  const plans = widgetLoadPlan(BOARD.items);
  const live = Object.create(null);
  for (let i = 0; i < plans.length; i += 1) live[plans[i].iid] = true;

  // release-18 insights: on the ROUTE load only, a settled reading that is
  // behind the store is dropped so it re-reads below — its last value stays in
  // LAST_READY, so the card draws it under the stale marker meanwhile. An
  // in-flight read ('loading') is left alone.
  if (revalidate) {
    for (let i = 0; i < plans.length; i += 1) {
      const iid = plans[i].iid;
      const env = BOARD.wdata[iid];
      if (env && env.phase !== 'loading' && widgetReadingBehind(iid)) delete BOARD.wdata[iid];
    }
  }

  // Prune: an envelope for a removed card is a reading nothing can display, and
  // keeping it would let a re-added iid inherit it (iids are never reused, so
  // this is belt-and-braces — but the map must not grow forever either).
  const held = Object.keys(BOARD.wdata);
  for (let i = 0; i < held.length; i += 1) {
    if (!live[held[i]]) { delete BOARD.wdata[held[i]]; LAST_READY.delete(held[i]); READ_REV.delete(held[i]); }
  }

  const pending = plans.filter((p) => !BOARD.wdata[p.iid]);
  if (!pending.length) return Promise.resolve(BOARD.wdata);

  // `progressive` is what makes the route's load able to return before the
  // batch has landed: each read patches its own card as it settles (see
  // PROGRESSIVE SETTLEMENT above) instead of the caller waiting for all of
  // them and painting once. The two are mutually exclusive by construction —
  // a caller that wants the settle repaint is a caller that is awaiting.
  const onSettle = progressive ? noteWidgetSettled : null;
  const runs = pending.map((p) => runWidgetLoad(p, onSettle));
  return Promise.allSettled(runs).then(() => {
    if (repaint) rerenderBoard();
    return BOARD.wdata;
  });
}

/**
 * invalidateWidgetData(iid) — this instance is now asking a DIFFERENT question.
 *
 * Dropping the envelope rather than keeping the old value is the honest move: a
 * card whose account knob just changed would otherwise print the previous
 * account's number under the new account's name until the read lands.
 */
function invalidateWidgetData(iid) {
  if (iid && BOARD.wdata[iid]) delete BOARD.wdata[iid];
  // A different question: its previous answer must not be shown stale.
  if (iid) LAST_READY.delete(iid);
}

/**
 * invalidateWidgetsByTemplate(tpls) — the CROSS-SCREEN half of the same idea.
 *
 * Live-QA send-back: saving an Explore question left Today's `explore-pin` and
 * `saved-investigations` cards printing "No saved Explore questions…" until the
 * app was restarted, and deleting one left the deleted row on screen. Neither
 * card was wrong to hold its reading — `syncWidgetData()` deliberately never
 * re-reads an instance that already has an envelope, which is exactly what
 * makes it safe to call after every board mutation. The missing half was that
 * nothing OUTSIDE the board could say "the question those cards asked has a
 * different answer now".
 *
 * Drops the envelopes for every PLACED instance of the named templates, so the
 * next `syncWidgetData()` (Today's route `load()`, which runs on each entry)
 * treats them as new and re-reads. Scoped to those templates on purpose —
 * clearing `BOARD.wdata` wholesale would make an unrelated screen's mutation
 * re-read a dozen cards that never changed.
 *
 * Safe to call from any screen at any time, including before the board has
 * ever been mounted: an empty `BOARD.items` drops nothing and the board's
 * first load reads fresh anyway.
 *
 * @param {string[]|string} tpls  template id(s), e.g. 'saved-investigations'
 * @returns {number} how many envelopes were dropped (test/debug affordance)
 */
export function invalidateWidgetsByTemplate(tpls) {
  const want = new Set(Array.isArray(tpls) ? tpls : [tpls]);
  const items = Array.isArray(BOARD.items) ? BOARD.items : [];
  let dropped = 0;
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    if (!it || !it.iid || !want.has(it.tpl)) continue;
    if (BOARD.wdata[it.iid]) { delete BOARD.wdata[it.iid]; dropped += 1; }
  }
  return dropped;
}

/**
 * The Today templates whose reading is a function of the SAVED-INVESTIGATION
 * store rather than of anything on the board. Named here, beside the lane that
 * owns the envelopes, rather than in Explore — the board knows its own
 * templates, and a hard-coded pair of strings in another screen would rot the
 * first time one is renamed.
 */
export const SAVED_INVESTIGATION_WIDGETS = Object.freeze(['explore-pin', 'saved-investigations']);

/**
 * loadWidgetData() → Promise<map>, resolved when the whole batch has settled.
 *
 * NO LONGER THE ROUTE'S ENTRY POINT — `beginWidgetData()` below is. This is
 * kept, unchanged in behaviour, as the AWAITING form: it is what a caller uses
 * when it genuinely needs every card's reading in hand before it proceeds
 * (the widget-invalidation tests, and any future caller that must act on the
 * settled board rather than paint it).
 */
export function loadWidgetData() {
  return syncWidgetData();
}

/**
 * beginWidgetData() → the envelope map, SYNCHRONOUSLY.
 *
 * The route `load()`'s entry point (see index.js). `syncWidgetData`'s prologue
 * — prune, open a `loading` envelope for every placed instance that declares
 * `load()`, kick the reads off — is synchronous and has therefore already run
 * by the time this returns, so the caller can publish the map and let the
 * screen paint. Every card that will hold a reading is already in the map at
 * phase 'loading', which is what lets the first paint draw the real board
 * geometry with typed loading faces rather than an empty one.
 *
 * The batch promise is deliberately DROPPED rather than returned: nothing may
 * await it (that is the defect this unit removes) and `syncWidgetData` can
 * never reject — `Promise.allSettled` inside it turns every widget's rejection
 * into that widget's own typed error envelope.
 */
export function beginWidgetData() {
  syncWidgetData({ progressive: true, revalidate: true });
  // optimize-16: the lead "What changed" strip reads alongside the cards and
  // patches only its own slot when it lands (never the board or the route).
  beginWhatChanged(activeWorkspaceId() || null, patchWhatChangedSlot);
  return BOARD.wdata;
}

/** Rewrite the What-changed slot in place — the Start-here slot's doctrine. */
function patchWhatChangedSlot() {
  const d = doc();
  const slot = d && typeof d.getElementById === 'function' ? d.getElementById(WHAT_CHANGED_SLOT_ID) : null;
  if (!slot) return false;
  try { slot.outerHTML = whatChangedSlotHTML(BOARD.editing); } catch (_) { return false; }
  return true;
}

/** Test/debug seam: the lane's current envelopes. Read-only by contract. */
export function widgetDataSnapshot() { return BOARD.wdata; }

/** Test/debug seam: does this instance hold a last reading to show while it re-reads? */
export function hasLastReading(iid) { return LAST_READY.has(iid); }

function repackIfNeeded() {
  if (isDragging()) return; // never repack mid-gesture
  const c = currentCols();
  if (c === BOARD.lastCols) return;
  flip(boardEl(), () => { rerenderBoard(); });
}

// ── the cfg sheet ──────────────────────────────────────────────────────────

function cfgTrigger(iid) {
  const b = boardEl();
  if (!b) return null;
  return b.querySelector('[data-action="config"][data-wid="'
    + String(iid).replace(/["\\]/g, '\\$&') + '"]');
}

/**
 * boardScroller() — the element that actually scrolls the board.
 *
 * `.content` is the shell's scroll box (the page itself does not scroll); the
 * board page is inside it. Resolved by walking up from the board so a shell
 * change cannot silently orphan B101's scroll preservation below.
 */
function boardScroller() {
  const d = doc();
  if (!d) return null;
  let n = boardEl();
  while (n && n !== d.body) {
    const ov = globalThis.getComputedStyle ? globalThis.getComputedStyle(n).overflowY : '';
    if ((ov === 'auto' || ov === 'scroll') && n.scrollHeight > n.clientHeight + 1) return n;
    n = n.parentElement;
  }
  return d.querySelector('.content');
}

/**
 * ── B101 (POLISH ITER-1, L08) · OPENING THE SHEET MOVED THE BOARD 1064px ────
 *
 * MEASURED, twice, on the interactive rig: with `metric-chart` scrolled into
 * view and settled, its ⚙ sat at y=281 and `.content` was at scrollTop 1091.
 * One click on that ⚙ and the sheet appeared at y=314 while the trigger jumped
 * to y=1372 — `.content` had been scrolled to 0 — so the sheet floated over
 * unrelated cards and the widget being configured was a full viewport off
 * screen. §1.4: a transient surface "anchors to and points at its trigger".
 *
 * THE CAUSE WAS THE FOCUS CALL AT THE BOTTOM OF THIS FUNCTION. `#cfg` is
 * `position: fixed`, so Chromium's scroll-focused-element-into-view pass
 * resolves the chip's position against `.content`'s scroll origin and scrolls
 * that box to 0 to "reveal" a node that was already fully visible. Nothing in
 * this file ever wrote `scrollTop` — the only entry in a scrollTop-setter trace
 * was a scroll EVENT fired between `focus()` and the line after it.
 *
 * Three rules now, in order:
 *   1. If the trigger is OUT of the scroller's view, scroll IT into view first
 *      — deliberately, before anything is measured — so the sheet is placed
 *      against a rect that will still be true a frame later.
 *   2. Position against the trigger, then move focus with `preventScroll`.
 *   3. Assert the scroll position afterwards. The guard is cheap and it is the
 *      thing that actually failed, so it is checked rather than assumed.
 */
function renderCfg() {
  const el = cfgEl();
  if (!el || !BOARD.cfgFor) return;
  const item = _itemOf(BOARD.items, BOARD.cfgFor);
  const trig = cfgTrigger(BOARD.cfgFor);
  if (!item || !trig || !BOARD.editing) { closeCfg(); return; }

  const sc = boardScroller();
  if (sc && typeof trig.getBoundingClientRect === 'function') {
    const st = cfgAnchorState(trig, sc);
    if (st === 'offscreen' && typeof trig.scrollIntoView === 'function') {
      trig.scrollIntoView({ block: 'center', behavior: 'auto' });
    }
  }
  const keepTop = sc ? sc.scrollTop : null;

  el.setAttribute('aria-label', 'Edit widget: ' + _titleOfItem(item));
  el.innerHTML = cfgHTML(item, { expand: BOARD.cfgExpand, keep: BOARD.cfgKeep });
  el.hidden = false;
  positionCfg(el, trig);
  trig.setAttribute('aria-expanded', 'true');
  el.classList.add('on');
  // Focus follows the knob that was just used; on first open it lands on the
  // first chip, which is what moves focus INTO the dialog.
  let target = null;
  if (BOARD.cfgFocus) {
    target = el.querySelector('[data-k="' + BOARD.cfgFocus.k.replace(/["\\]/g, '\\$&')
      + '"][data-v="' + String(BOARD.cfgFocus.v).replace(/["\\]/g, '\\$&') + '"]');
  }
  if (!target) target = el.querySelector('[data-action="cfgset"]');
  if (target && typeof target.focus === 'function') {
    // `preventScroll` is the fix; the assertion below is the proof it held.
    try { target.focus({ preventScroll: true }); } catch (_) { target.focus(); }
  }
  if (sc && keepTop != null && sc.scrollTop !== keepTop) {
    sc.scrollTop = keepTop;
    positionCfg(el, trig);
  }
}

function closeCfg(refocusTrigger) {
  const el = cfgEl();
  // L13/B101-anchor: the caret is a body sibling (see cfg-sheet.js), so it has
  // to be retired on every close path, not just the one that owns `cfgFor`.
  hideCfgBeak(doc());
  if (!BOARD.cfgFor) {
    if (el && !el.hidden) { el.hidden = true; el.innerHTML = ''; }
    return;
  }
  const trig = cfgTrigger(BOARD.cfgFor);
  BOARD.cfgFor = null;
  BOARD.cfgFocus = null;
  BOARD.cfgExpand = {};
  BOARD.cfgKeep = {};
  if (el) { el.classList.remove('on'); el.hidden = true; el.innerHTML = ''; }
  if (trig) {
    trig.setAttribute('aria-expanded', 'false');
    if (refocusTrigger && typeof trig.focus === 'function') trig.focus();
  }
}

function openCfg(iid) {
  if (!BOARD.editing) return; // never outside edit mode
  const item = _itemOf(BOARD.items, iid);
  if (!item || !getWidget(item.tpl) || !getWidget(item.tpl).cfgSchema) return;
  closePopover(true);
  BOARD.cfgFor = iid;
  BOARD.cfgFocus = null;
  BOARD.cfgExpand = {};
  BOARD.cfgKeep = cfgKeepFor(item);
  renderCfg();
  say('Editing ' + _titleOfItem(item) + '. Escape closes.');
}

// ── the shared api handed to drag.js / keymove.js ──────────────────────────

let RAIL_VM = null;

const boardApi = {
  board: boardEl,
  getItems: () => BOARD.items,
  setItems: (next) => { BOARD.items = next; },
  getPacked: () => BOARD.packed,
  setPacked: (p) => { BOARD.packed = p; },
  cols: currentCols,
  editing: () => BOARD.editing,
  activeElement: () => (doc() ? doc().activeElement : null),
  rerenderBoard,
  save: saveBoard,
  say,
  closeCfg,
  repackIfNeeded,
  suppressPopovers: (on) => setPopoverSuppressed(on),
  canAdd: (tpl) => _canAdd(BOARD.items, tpl),
  addWidget: (tpl, at, size) => addWidget(tpl, at, size),
  // A drop (pointer drag or keyboard carry) has been saved: `order` is the
  // board as it was when the widget was picked up. One undo entry per move.
  moved: (order, iid, title) => noteMoved(order, iid, title),
};

// ── BOARD UNDO (1.9 Plan D, Today Task 2) ──────────────────────────────────
//
// Every change this board makes that a person can take back pushes ONE entry
// onto the app's undo stack (core/undo-stack.js) and shows the kit's 10 s Undo
// toast (core/toast.js undoToast). ⌘Z, the Edit menu's "Undo Last Change" and
// the toast's own Undo all reach the same entry; the stack owns the modal rule,
// the one-at-a-time rule and every refusal toast.
//
// An entry is the board as it was BEFORE the change (`snapshotBoard()`) plus the
// board as the change LEFT it (`boardFace()`, a string). Its undo:
//   · refuses while another artist's board is showing (Today's own workspace
//     or the app's chosen artist is not the one the change was made on): it
//     never writes one artist's board into another's, and never changes a
//     board the person is not looking at under another artist's name;
//   · refuses when the board is no longer what the change left (a knob change,
//     a migration, anything not on the stack): restoring the old snapshot then
//     would silently undo that later change as well, or lose a tile;
//   · otherwise writes the snapshot back to `snap.wsId`, persists, repaints,
//     and says what it did.
// A refusal writes nothing. The words come back as `{ ok: false, reason }` and
// the stack says them once. No time limit: after the toast is gone the entry
// stays on ⌘Z while the board it belongs to still exists (`valid`).
//
// Tasks have no undo here: the Tasks card is read-only and the Journal owns
// task editing and its undo (widgets/tasks.js). No control emits the task
// verbs below, so Today never writes `today.tasks.v1` through them.

// The app's state object (ctx === state), seen by every board verb. Read only
// to compare the app's chosen artist with the board an undo belongs to.
let APP_CTX = null;

const UNDO_CHANGED = 'Not undone: the board has changed since. Nothing changed.';
const UNDO_SAVE_FAILED = 'Not undone: the board could not be saved. Nothing changed.';
function undoOtherBoard(wsId) {
  const ws = workspaceById(wsId);
  const name = ws && ws.name ? String(ws.name) : '';
  return name
    ? 'Not undone: that change was made on ' + name + '’s board. Nothing changed.'
    : 'Not undone: that change was made on another artist’s board. Nothing changed.';
}

/** snapshotBoard() -> { wsId, items, chrome, seq }: the board as it is now, deep-copied. */
function snapshotBoard() {
  return {
    wsId: activeWorkspaceId(),
    items: _cloneItems(BOARD.items),
    chrome: BOARD.chrome,
    seq: _seq(),
  };
}

/** The cfg keys of a template's view knobs (a tab, say): not board changes. */
function viewKnobKeys(tpl) {
  const def = getWidget(tpl);
  return ((def && def.cfgSchema) || []).filter((k) => k && k.view === true).map((k) => k.key);
}

/**
 * The board's stored face (items in their stored shape, and its style), as one
 * string. A view knob (1.9 Plan D Task 8: What changed's tab) is left out: a
 * tab switch is a view switch, so it must not make an older undo refuse.
 */
function boardFace(items, chrome) {
  const stored = toStored(items || BOARD.items).map((it) => {
    const keys = viewKnobKeys(it.tpl);
    if (!keys.length || !it.cfg || typeof it.cfg !== 'object') return it;
    const cfg = { ...it.cfg };
    for (const k of keys) delete cfg[k];
    return { ...it, cfg };
  });
  return JSON.stringify({ items: stored, chrome: chrome == null ? BOARD.chrome : chrome });
}

/** carryViewKnobs(into, from): the view knobs the person is looking at survive an undo. */
function carryViewKnobs(into, from) {
  const byIid = new Map((Array.isArray(from) ? from : []).map((it) => [it.iid, it]));
  for (const it of Array.isArray(into) ? into : []) {
    const was = byIid.get(it.iid);
    if (!was || !was.cfg) continue;
    for (const k of viewKnobKeys(it.tpl)) {
      if (Object.prototype.hasOwnProperty.call(was.cfg, k)) it.cfg = { ...(it.cfg || {}), [k]: was.cfg[k] };
    }
  }
  return into;
}

function boardExists(wsId) {
  return !!(wsId && BOARD.record && BOARD.record.boards
    && Object.prototype.hasOwnProperty.call(BOARD.record.boards, wsId));
}

/** null when an undo for `wsId` may run here, else the refusal. */
function undoRefusalFor(wsId) {
  if (!boardExists(wsId)) return { ok: false };
  const app = APP_CTX && APP_CTX.activeArtistId != null ? String(APP_CTX.activeArtistId) : null;
  if (activeWorkspaceId() !== wsId || (app && app !== wsId)) return { ok: false, reason: undoOtherBoard(wsId) };
  return null;
}

/** boardUndo(label, snap, done) -> id: push the entry for a change already made and saved. */
function boardUndo(label, snap, done) {
  if (!snap || !snap.wsId) return null;
  const after = boardFace();
  if (after === boardFace(snap.items, snap.chrome)) return null; // nothing changed
  let toast = null;
  const id = pushUndo({
    label,
    valid: () => boardExists(snap.wsId),
    // Live look: once the undo has run (⌘Z, the Edit menu or the toast), the
    // change's toast keeps its words and offers no live Undo.
    undo: () => {
      const r = restoreSnapshot(snap, after, done);
      const spend = (x) => { if (x && x.ok) spendUndoToast(toast); return x; };
      return r && typeof r.then === 'function' ? r.then(spend) : spend(r);
    },
  });
  toast = undoToast(label, id);
  return id;
}

/** spendUndoToast(el) — take the Undo button off a toast whose undo already ran. */
function spendUndoToast(el) {
  const btn = el && typeof el.querySelector === 'function' ? el.querySelector('.kit-btn') : null;
  if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
}

/** restoreSnapshot(snap, after, done) -> { ok: true } | { ok: false, reason } */
function restoreSnapshot(snap, after, done) {
  const refused = undoRefusalFor(snap.wsId);
  if (refused) return refused;
  // A carry in flight is judged by the order it picked up from, without
  // writing it: a refusal must leave storage as it was. The carry is put back
  // (and that order saved) only when the undo goes ahead.
  const carried = isCarrying() ? carriedOrder() : null;
  if (boardFace(carried || BOARD.items) !== after) return { ok: false, reason: UNDO_CHANGED };
  if (carried) cancelKeyMove(true, boardApi);
  if (isDragging()) cancelDrag();
  if (boardFace() !== after) return { ok: false, reason: UNDO_CHANGED };
  // The board as it is before the undo, to put back if the write fails.
  const ws = snap.wsId;
  const rec = BOARD.record;
  const prior = {
    items: BOARD.items, chrome: BOARD.chrome, seq: _seq(),
    stored: rec.boards[ws], chromeBy: rec.chromeBy ? rec.chromeBy[ws] : undefined,
    hadChromeBy: !!rec.chromeBy, hadChromeFor: !!(rec.chromeBy && Object.prototype.hasOwnProperty.call(rec.chromeBy, ws)),
    recChrome: rec.chrome, recSeq: rec.seq, mig: rec.mig,
  };
  _setSeq(snap.seq); // never moves the iid counter back (board.js setSeq)
  BOARD.items = carryViewKnobs(_cloneItems(snap.items), prior.items);
  BOARD.chrome = snap.chrome;
  // The item set was replaced; with Today off screen rerenderBoard() packs
  // nothing, so the cached pack would describe the old set (W4).
  invalidatePack();
  if (!saveBoard()) {
    BOARD.items = prior.items;
    BOARD.chrome = prior.chrome;
    _setSeq(prior.seq);
    rec.boards[ws] = prior.stored;
    if (!prior.hadChromeBy) delete rec.chromeBy;
    else if (!prior.hadChromeFor) delete rec.chromeBy[ws];
    else rec.chromeBy[ws] = prior.chromeBy;
    rec.chrome = prior.recChrome;
    rec.seq = prior.recSeq;
    rec.mig = prior.mig;
    invalidatePack();
    rerenderBoard();
    return { ok: false, reason: UNDO_SAVE_FAILED };
  }
  closeCfg();
  closePopover(true);
  flip(boardEl(), () => {
    // The restored iids' readings were pruned when the change replaced them,
    // so they are read again rather than republished from before the change.
    syncWidgetData({ repaint: true });
    rerenderBoard();
  });
  rerenderRail(RAIL_VM);
  rerenderDock();
  say(done);
  showToast('info', done);
  return { ok: true };
}

/** A drop was saved: one entry, unless the widget landed where it started. */
function noteMoved(order, iid, title) {
  if (!Array.isArray(order)) return;
  const snap = snapshotBoard();
  snap.items = _cloneItems(order);
  const ttl = title || _titleOfItem(_itemOf(BOARD.items, iid) || {});
  boardUndo('Moved “' + ttl + '”.', snap, '“' + ttl + '” is back where it was.');
}

// ── mutations ──────────────────────────────────────────────────────────────

function setEditing(on) {
  if (BOARD.editing === on) return;
  BOARD.editing = on;
  const d = doc();
  if (d) d.body.classList.toggle('board-editing', on);
  if (isCarrying()) cancelKeyMove(true, boardApi);
  if (!on) closeCfg(); // the sheet cannot outlive edit mode
  const page = d ? d.getElementById('sa-board-page') : null;
  if (page) page.classList.toggle('editing', on);
  // 2026-09-27 optimize-16 edit-mode: the band head's editing/view shapes now
  // differ (pill + undo toast + Restore defaults + kbd hint vs. one button),
  // so it is rebuilt wholesale rather than patched in place — see
  // `rerenderBandHead`'s own note.
  rerenderBandHead();
  flip(boardEl(), () => { rerenderBoard(); });
  rerenderDock();
  // The dock just mounted (or is about to be torn down) — either way this is
  // the one place `setEditing` flips true, so it is the one place to kick the
  // tray's own data batch off. `loadTrayData` no-ops when nothing new needs
  // reading (already-cached templates) and is never called on close.
  if (on) loadTrayData();
  const b = boardEl();
  if (b) bindBoardDrag(b, boardApi);
  // The strip is a view-mode surface (like Start-here): hide it while arranging.
  patchWhatChangedSlot();
  say(on ? 'Edit mode on. Widgets can be moved, resized and removed.' : 'Edit mode off.');
}

/**
 * A3. Applying a size KEEPS the presentation knob if it is still legal at the
 * new size, and falls back to the template default OUT LOUD if it is not. A
 * knob that silently reverted would be the customization equivalent of a
 * number that changed without saying so.
 *
 * 2026-09-27 optimize-16 edit-mode: this used to be `cycleSize(iid)`, walking
 * to the NEXT legal size on every click of the (now retired) cycling chip.
 * The chip opens a size MENU instead (pop-keys.js's `sizemenu:`), so the size
 * is now named directly by the menu row the owner picked — `applyWidgetSize`
 * is that one shared landing point, called by the `size-pick` verb below.
 */
function applyWidgetSize(iid, size) {
  const i = indexOfIid(BOARD.items, iid);
  if (i < 0) return;
  const item = BOARD.items[i];
  const def = getWidget(item.tpl);
  if (!def || def.sizes.indexOf(size) < 0 || size === item.size) return;
  const styleBefore = item.cfg ? item.cfg.style : undefined;
  const labelBefore = styleBefore == null ? null : cfgOptLabel(item, 'style', styleBefore);
  const snap = snapshotBoard();
  const sizeBefore = item.size;

  flip(boardEl(), () => { item.size = size; normalizeCfg(item); rerenderBoard(); });
  saveBoard();
  if (BOARD.cfgFor === iid) renderCfg();
  const ttl = _titleOfItem(item);
  boardUndo('“' + ttl + '” is now ' + sizeName(size, true).toLowerCase() + '.', snap,
    '“' + ttl + '” is back to ' + sizeName(sizeBefore, true).toLowerCase() + '.');

  const styleAfter = item.cfg ? item.cfg.style : undefined;
  if (styleBefore != null && styleAfter !== styleBefore) {
    say(_titleOfItem(item) + ' resized to ' + sizeName(size, true).toLowerCase() + '. ' + labelBefore
      + ' is not available at that size, so the presentation fell back to '
      + cfgOptLabel(item, 'style', styleAfter) + '.');
  } else {
    say(_titleOfItem(item) + ' resized to ' + sizeName(size, true).toLowerCase() + '.');
  }
}

function removeWidget(iid) {
  const item = _itemOf(BOARD.items, iid);
  if (!item) return;
  const ttl = _titleOfItem(item);
  // "Remove Widget" can arrive from the size menu (pop-keys.js's `sizemenu:`),
  // whose popover is still open at the moment this runs — it is about to
  // outlive the card it was anchored to, so it closes here rather than
  // floating over whatever took that card's place.
  closePopover(true);
  if (BOARD.cfgFor === iid) closeCfg();
  // Resolve the index at splice time, not click time — a second removal during
  // the exit animation would otherwise shift this position.
  const i = indexOfIid(BOARD.items, iid);
  if (i < 0) return;
  // A removal is one entry on the app's undo stack (1.9 Plan D Task 2): the
  // board as it was, restored whole by `restoreSnapshot` while nothing else
  // has changed it since (mock: `Removed "Posts" · Undo`).
  const snap = snapshotBoard();
  // FR-7: drop the reading with the card. No repaint is asked for — the board
  // has already been rebuilt without it and nothing new is being read.
  invalidateWidgetData(iid);
  flip(boardEl(), () => { BOARD.items.splice(i, 1); rerenderBoard(); });
  rerenderDock();
  saveBoard();
  rerenderRail(RAIL_VM);
  boardUndo('Removed “' + ttl + '”.', snap, '“' + ttl + '” is back on the board.');
  say(ttl + ' removed. ' + BOARD.items.length + ' widgets on the board.');
}

/**
 * addWidget(tpl, at) — takes a TEMPLATE key and mints a new INSTANCE of it. A
 * singleton that is already placed is refused here as well as in the tray: the
 * tray's disabled "+" is the affordance, this is the guard.
 */
function addWidget(tpl, at, size) {
  if (!_canAdd(BOARD.items, tpl)) return;
  const def = getWidget(tpl);
  const where = (typeof at === 'number' && at >= 0 && at <= BOARD.items.length)
    ? at : BOARD.items.length;
  // WAVE-B-3: the tray adds at the template's DECLARED default size, not at
  // whatever its legal-size list happens to start with. For every template that
  // declares nothing the two are the same value.
  // optimize-16 · U14: the gallery's size picker may ask for another LEGAL
  // size; anything the template does not offer falls back to the default.
  const want = (size && def && def.sizes.indexOf(size) >= 0) ? size : defaultSizeOf(def);
  const item = makeItem(tpl, want);
  if (!item) return;
  const snap = snapshotBoard();
  flip(boardEl(), () => {
    BOARD.items.splice(where, 0, item);
    // FR-7: opened BEFORE the paint below, so a data-bearing card arrives
    // wearing the shared loading state rather than its own "nothing captured"
    // face — which would be a false claim about a read that is in flight.
    syncWidgetData({ repaint: true });
    rerenderBoard();
  });
  rerenderDock();
  saveBoard();
  rerenderRail(RAIL_VM);
  const ttl = _titleOfItem(item);
  boardUndo('Added “' + ttl + '”.', snap, '“' + ttl + '” is off the board again.');
  say(ttl + ' added at position ' + (where + 1) + ' of ' + BOARD.items.length + '.');
}

function resetLayout() {
  closeCfg();
  const snap = snapshotBoard();
  flip(boardEl(), () => {
    BOARD.items = defaultBoard();
    // Reset mints FRESH iids, so every envelope on the lane belongs to a card
    // that no longer exists: the prune drops them all and the default board's
    // data-bearing cards are read again.
    syncWidgetData({ repaint: true });
    rerenderBoard();
  });
  saveBoard();
  rerenderRail(RAIL_VM);
  rerenderDock();
  boardUndo('Board reset to the default layout.', snap, 'Board layout put back.');
  say('Layout reset to the default arrangement. ' + BOARD.items.length + ' widgets placed.');
}

// `undoReset` (the old single-slot restore) became `restoreSnapshot` in the
// BOARD UNDO block above: one restore for every board change on the stack.

function setChrome(v) {
  if (CHROMES.indexOf(v) < 0) return;
  const changed = v !== BOARD.chrome;
  const snap = changed ? snapshotBoard() : null;
  BOARD.chrome = v;
  const b = boardEl();
  if (b) b.dataset.chrome = v;
  rerenderDock();
  saveBoard();
  if (changed) boardUndo('Board style changed.', snap, 'Board style put back.');
  say('Board style set to ' + v + '.');
}

/**
 * A knob change: mutate cfg, re-normalise (so a knob that invalidates another
 * knob's value is resolved in ONE place), re-render through `flip()` because
 * geometry can change, persist, then rebuild the sheet.
 *
 * COLLATERAL CHANGES ARE ANNOUNCED. A cfg value that changed on its own is
 * exactly the customization equivalent of a number that changed without saying
 * why — the A3 rule from `cycleSize`, applied to every knob rather than only to
 * `style`. Multi-value knobs are reported as a COUNT, because reading out
 * seventeen account names is not an announcement.
 */
/**
 * setViewKnob(iid, key, value) — a view knob (`view: true` in cfgSchema) set
 * from the tile itself: validated against the knob's options, saved, the one
 * card rerendered in place. No undo entry, no data reload (the tile's reading
 * already holds every tab).
 */
function setViewKnob(iid, key, value) {
  const item = iid ? _itemOf(BOARD.items, iid) : null;
  if (!item) return;
  const def = getWidget(item.tpl);
  const knob = ((def && def.cfgSchema) || []).filter((k) => k.key === key && k.view === true)[0];
  if (!knob) return;
  const opt = knobOptions(def, knob, item).filter((o) => String(o.v) === String(value))[0];
  if (!opt || opt.disabled) return;
  if (item.cfg && item.cfg[key] === opt.v) return;
  item.cfg = { ...(item.cfg || {}), [key]: opt.v };
  saveBoard();
  if (!patchWidgetCard(iid)) rerenderBoard();
}

function cfgSet(iid, key, value) {
  const item = _itemOf(BOARD.items, iid);
  if (!item) return;
  const def = getWidget(item.tpl);
  const knob = ((def && def.cfgSchema) || []).filter((k) => k.key === key)[0];
  if (!knob) return;
  const opts = knobOptions(def, knob, item);
  const opt = opts.filter((o) => String(o.v) === String(value))[0];
  if (!opt || opt.disabled) return;

  const cfgBefore = JSON.parse(JSON.stringify(item.cfg || {}));
  let msg;

  if (knob.kind === 'multi') {
    const res = chipToggle(item.cfg[key] || [], opt.v, {
      kind: 'multi',
      min: knob.min || 1,
      max: knob.max,
      options: opts,
      defaults: (defaultCfgOf(item.tpl)[key] || []),
      noun: knob.noun || '',
    });
    // `refused` means the selection did NOT move: announce the refusal instead
    // of re-rendering as if something happened.
    if (res.refused) { say(res.message); return; }
    if (!res.changed) return;
    item.cfg[key] = res.next;
    msg = res.message;
  } else {
    if (item.cfg[key] === opt.v) return;
    item.cfg[key] = opt.v;
    msg = defStr(knob.label, item.cfg, item) + ' set to ' + (opt.lbl == null ? opt.v : opt.lbl) + '.';
  }

  normalizeCfg(item);
  const collateral = ((def && def.cfgSchema) || []).filter((k) => k.key !== key)
    .filter((k) => JSON.stringify(cfgBefore[k.key]) !== JSON.stringify(item.cfg[k.key]))
    .map((k) => defStr(k.label, item.cfg, item) + ' followed to '
      + (k.kind === 'multi'
        ? ((item.cfg[k.key] || []).length + ' selected')
        : cfgOptLabel(item, k.key, item.cfg[k.key])));

  BOARD.cfgFocus = { k: key, v: String(opt.v) };
  // FR-7: a knob change is a change of QUESTION. The old reading is dropped
  // rather than left on screen under the new knob's label — a card whose
  // account knob just moved would otherwise print the previous account's number
  // beside the new account's name until the read lands. Opened before the paint
  // so the card shows `loading`, not a stale value and not a fake zero.
  invalidateWidgetData(iid);
  syncWidgetData({ repaint: true });
  flip(boardEl(), () => { rerenderBoard(); });
  saveBoard();
  renderCfg();
  say(_titleOfItem(item) + ' · ' + msg + (collateral.length ? ' ' + collateral.join('. ') + '.' : ''));
}

// ── workspace switching (W3) ───────────────────────────────────────────────

function switchWorkspace(id, ctx) {
  if (!id || id === activeWorkspaceId()) return;
  if (isCarrying()) cancelKeyMove(true, boardApi); // rolls the carry back INTO the outgoing board
  closeCfg();
  closePopover(true);
  // Today WB: no save of the outgoing board here. Every change a person makes
  // saves itself when made (a cancelled carry's rollback too), so a save at
  // the switch could only store what load made of the stored board, or write
  // over a record this build cannot read.
  if (!setActiveWorkspace(id)) return;
  saveWorkspaceId(id);
  const st = boardStateFor(BOARD.record, id, {
    firstWsId: firstWorkspaceId(),
    fallbackItems: defaultBoard(),
  });
  BOARD.items = st.items;
  BOARD.chrome = st.chrome;
  BOARD.tasks = readTasks(id);
  seedTaskSeq(BOARD.tasks);
  BOARD.taskDraft = ''; // a half-typed task belongs to the workspace it was typed in
  // FR-7: the lane is WIPED, not pruned. The incoming board's iids may collide
  // with nothing, but a reading is scoped to the artist it was read for, and
  // carrying one across the switcher is the cross-workspace leak W4 exists to
  // close. Every in-flight reply is orphaned by the token check.
  resetWidgetData(id);
  syncWidgetData({ repaint: true });
  // The startup save's rule (initBoard): a workspace with nothing stored gets
  // its default recorded; a stored board, read or not, is left as it is; a
  // record this build cannot read is never written by a switch.
  const storedBoard = BOARD.record && BOARD.record.boards ? BOARD.record.boards[id] : undefined;
  if (!BOARD.keepStoredRecord && storedBoard === undefined) saveBoard();
  invalidatePack(); // same rule as initBoard's — the item set just changed
  // The workspace id IS the accountId, so the shared app state and every social
  // adapter downstream of it must move with the board — otherwise the cards
  // would redraw against the OUTGOING artist's read model, which is exactly the
  // cross-workspace leak W4 exists to close.
  if (ctx) {
    ctx.activeArtistId = id;
    if (typeof ctx._rerenderWithLoad === 'function') ctx._rerenderWithLoad();
  }
  say(switchAnnouncement(activeWorkspaceName(), BOARD.items.length, BOARD.tasks.length));
}

// ── tasks (device-local by design) ─────────────────────────────────────────

// TODAY-REFINED.html:5798 — the two bounds the list is allowed to hold.
const TASK_MAX = 100;
const TASK_LEN = 240;

function persistTasks() { saveTasks(activeWorkspaceId(), BOARD.tasks); }

/**
 * seedTaskSeq(list) — advance the id counter past every id already stored.
 *
 * IDs must be UNIQUE or toggle/delete mutate the first look-alike row. The
 * artifact tracks `taskSeq` inside its own loader; this renderer's loader
 * (`persistence.js#readTasks`) is a pure validator with no counter, so the
 * counter is seeded here from the ids that survived it.
 */
function seedTaskSeq(list) {
  let n = 0;
  (list || []).forEach((t) => {
    const v = Number(String((t && t.id) || '').replace(/^t/, ''));
    if (Number.isFinite(v) && v > n) n = v;
  });
  BOARD.taskSeq = n;
}

/**
 * tasksCommit(focusInput) — the ONE tail all four task mutations share
 * (TODAY-REFINED.html:5900-5910): persist, re-render through `flip()`, then put
 * focus back where the owner left it. `rerenderBoard()` rebuilds the card
 * wholesale, so the input node the owner was typing into is replaced — its
 * value rides in `BOARD.taskDraft` and is restored by the template rather than
 * being lost to a re-render.
 */
function tasksCommit(focusInput) {
  persistTasks();
  flip(boardEl(), () => { rerenderBoard(); });
  if (!focusInput) return;
  const d = doc();
  const el = d ? d.querySelector('#sa-board .wcard[data-tpl="tasks"] .tkin') : null;
  if (!el || el.disabled) return;
  if (typeof el.focus === 'function') el.focus();
  try { el.setSelectionRange(el.value.length, el.value.length); } catch (_) { /* not a text input */ }
}

function taskOpenCount() { return BOARD.tasks.filter((t) => !t.done).length; }

/**
 * taskAdd(text) — the WRITE end of the device-local list.
 *
 * Without this the key `today.tasks.v1.<wsId>` could never be written non-empty
 * and `task-toggle` / `task-del` / `task-clear` would be permanently
 * unreachable — three registered verbs guarding a list nothing can fill.
 */
function taskAdd(text) {
  const t = String(text == null ? '' : text).trim().slice(0, TASK_LEN);
  if (!t) { say('Nothing to add — the field is empty.'); return; }
  if (BOARD.tasks.length >= TASK_MAX) {
    say('This list holds at most ' + TASK_MAX + ' tasks. Clear some first.');
    return;
  }
  BOARD.taskSeq += 1;
  BOARD.tasks.push({ id: 't' + BOARD.taskSeq, text: t, done: false });
  BOARD.taskDraft = '';
  tasksCommit(true);
  say('Task added. ' + taskOpenCount() + ' open.');
}

function taskToggle(tid) {
  const t = BOARD.tasks.filter((x) => x.id === tid)[0];
  if (!t) return;
  t.done = !t.done;
  tasksCommit(false);
  say(t.text + (t.done ? ' done.' : ' reopened.'));
}
function taskDelete(tid) {
  const i = BOARD.tasks.findIndex((x) => x.id === tid);
  if (i < 0) return;
  const t = BOARD.tasks[i];
  BOARD.tasks.splice(i, 1);
  tasksCommit(false);
  say(t.text + ' deleted.');
}
function taskClearDone() {
  const before = BOARD.tasks.length;
  BOARD.tasks = BOARD.tasks.filter((t) => !t.done);
  if (BOARD.tasks.length === before) return;
  tasksCommit(false);
  const n = before - BOARD.tasks.length;
  say(n + ' completed tasks cleared.');
}

// Small imports resolved late to keep the import block above readable.
import { chipToggle } from '../../components/chips.js';
import { defaultCfg as defaultCfgOf } from './board.js';

// ── THE 18-VERB DELEGATED ACTION SET ───────────────────────────────────────
//
// The artifact's `data-action` vocabulary, VERBATIM (register W1c):
//   add · cfgset · chrome · config · edit · grab · pop · remove · reset ·
//   restore-alarm · size · task-clear · task-del · task-toggle · traycat ·
//   ws
// (1.9 Plan D Task 3: `wsadd` and `wsmenu` are deleted with Today's own
// artist menu. The shell's menu is the one artist switch.)
// (1.9 Plan D Task 2: the artifact's `undo` verb is deleted. Undo is the app's
// one stack now: ⌘Z, the Edit menu and the kit toast's own Undo button.)
// `pop`'s TOGGLE is U-10's — the popover component owns opening, pinning,
// positioning and dismissal, on every screen. What this file owns is `pop`'s
// SEAT IN THE ORDER: a verb that is not in this registry never reaches the
// preamble at all, so `pop` is registered here as an empty seat, and
// `withSupersession` returns it before rules 2-4.
//
// RECORDED DEVIATION (L1) — D-U20-2. `trayq` is a NINETEENTH name. The artifact
// binds a direct `input` listener to `#trayq`; this renderer's law is delegated
// `data-action` only, so the search field carries one. Same behaviour, one more
// name in the vocabulary.
//
// RECORDED DEVIATION (L1) — D-U20-1. `board-src` is a TWENTIETH name, and it is
// the door the artifact opens from its click-away branch:
//
//     if (!editing && !e.target.closest('a')){
//       const card = e.target.closest('#board .wcard[data-src]');
//       if (card) location.href = card.dataset.src;         // :8329-8330
//     }
//
// A mockup navigates between static pages, so its card carries an href and the
// branch assigns `location.href`. This app has ONE navigation seam
// (router/index.js's `navigateTo`, which owns the REHOMED_ROUTES redirect, the
// shared clear block and the history push) and ONE event law (delegated
// `data-action`), so the card carries `data-action="board-src"` + `data-src=
// "<route>"` and the verb below navigates. It is emitted ONLY in view mode —
// while the board is being arranged a card is an object, not a door — which is
// the same gate `wheadHTML` already applies to the "explore →" chip and
// `20-today.css`'s `.board-page:not(.editing) … cursor:pointer` to the cursor.
// The artifact's three preconditions are preserved exactly: not editing, not on
// a real link, and NOTHING was open (a click that dismisses a popover or the
// sheet is consumed by the dismissal — see `hadOpen` below).
//
// REGISTERED ROUTE-SCOPED, NOT GLOBALLY. `edit`/`add`/`size`/`remove`/`reset`
// are exactly the generic names core/events.js documents as the
// shadowing hazard in a flat Map: whichever screen's index.js imported last
// would win globally. `registerRouteActions('today', …)` resolves the
// (route, action) pair first, so the artifact's verbatim names are safe here
// and no other screen's identically-named handler is disturbed.

// `ws` (switch to the artist named by `data-ws`) returns BEFORE every
// supersession rule. 1.9 Plan D Task 3: Today's own artist menu and its two
// other verbs are gone; the shell's menu is the one switch, and nothing on
// Today emits `ws` today. The verb is kept as the board's switch seam.
const WS_VERBS = ['ws'];

/**
 * PART 11's SUPERSESSION PREAMBLE (TODAY-REFINED.html:8341-8357), run before
 * EVERY click verb on this board, in this order — and the order is the contract:
 *
 *   1. (retired with Today's artist menu, 1.9 Plan D Task 3);
 *   2. any action other than `pop` SUPERSEDES an open popover;
 *   3. a click mutation SUPERSEDES a keyboard carry. Cancelling FIRST, with its
 *      PERSISTED rollback, keeps the item list, the screen and storage in one
 *      story no matter which order the owner mixes keys and clicks. Without it,
 *      an Escape after a mid-carry ✕ resurrects the removed widget AND writes
 *      it back to `today.boards.v1`;
 *   4. anything that is not a knob in the sheet, the ⚙ that owns it, or the
 *      size control of the very widget it is configuring, DISMISSES the sheet.
 *      Size is spared because the sheet names the current size in its header and
 *      because A3's presentation fallback happens on a size change — the sheet
 *      has to be on screen to show the knob it just moved. A size click on
 *      ANOTHER widget still dismisses it.
 *
 * `pop` returns before rules 2-4 (the artifact's `:8345`), so a ⓘ neither
 * supersedes the popover (it IS the popover), nor cancels a carry, nor closes
 * the sheet. The toggle itself stays U-10's.
 *
 * The fifth argument handed to the wrapped verb, `{ hadOpen }`, is the artifact's
 * click-away `hadOpen` (`:8324`): it names whether this click was CONSUMED by a
 * dismissal. Only `board-src` reads it.
 *
 * `popWasOpen` is read from U-10's PRE-EVENT record, not from the live flag.
 * The artifact samples `hadOpen` before `closePop()`; this handler runs at
 * document-bubble time, and reading the live flag there is only correct while
 * nothing upstream has already closed the popover. `popoverWasOpenBefore(event)`
 * is the component's published fact, sampled at window-CAPTURE before any
 * listener ran, so the answer is the same no matter who else binds what. The
 * `|| isPopoverOpen()` tail covers a verb invoked directly (a test, a synthetic
 * call) with no real event to sample.
 */
function withSupersession(act, fn) {
  return (t, ctx, eventType, event) => {
    // BOARD UNDO reads the app's chosen artist from here (ctx === state).
    if (ctx && typeof ctx === 'object') APP_CTX = ctx;
    // `trayq` is the input-event verb (D-U20-2). The artifact binds it as a
    // direct `input` listener OUTSIDE PART 11, so it runs none of these rules.
    // `trayq` (input) and `traycat` (change, B127's pop-up button) are the two
    // NON-CLICK verbs on this screen. The preamble's rules 2-4 are all about
    // one click superseding an open transient surface; a keystroke in the tray
    // field and a category change are neither, and gating them on `click`
    // would drop the event entirely.
    if (act === 'trayq') return fn(t, ctx, eventType, event);
    if (act === 'traycat' && eventType && eventType !== 'click') return fn(t, ctx, eventType, event);
    if (eventType && eventType !== 'click') return undefined;
    if (WS_VERBS.indexOf(act) >= 0) return fn(t, ctx, eventType, event);

    // :8345 — `pop` returns here. Rules 2-4 are not its business.
    if (act === 'pop') return fn(t, ctx, eventType, event, { hadOpen: false });

    const popWasOpen = popoverWasOpenBefore(event) || isPopoverOpen();
    closePopover();

    const cfgWasOpen = !!BOARD.cfgFor;
    if (isCarrying()) cancelKeyMove(true, boardApi);

    const wid = (t && t.dataset) ? t.dataset.wid : undefined;
    // `cfgmore` (B118's in-place disclosure) joins `cfgset` here: it is a
    // control INSIDE the sheet, so it cannot be the click that dismisses it.
    if (act !== 'cfgset' && act !== 'cfgmore' && act !== 'config'
      && !(act === 'size' && wid === BOARD.cfgFor)) closeCfg();

    return fn(t, ctx, eventType, event, { hadOpen: popWasOpen || cfgWasOpen });
  };
}

/**
 * _openPinnedInvestigation(cardEl, ctx) → true when it navigated.
 *
 * A pinned Explore question is a door to THAT QUESTION. This resolves the card's
 * instance → its `cfg.investigation` → the saved record, and drills into Explore
 * with the exact state the question was saved in — family, chips, persona scope,
 * muted platforms — via the SAME investigationSeed() Explore's own "open a saved
 * question" handler uses. One definition of "reproducing a question", two call
 * sites.
 *
 * Returns false (letting the caller's plain navigate run) whenever it cannot do
 * that honestly: no instance, nothing selected, the record gone from the store,
 * or a family this build no longer has. Landing on Explore's own last state is a
 * truthful fallback; landing on a DIFFERENT question under this card's name is
 * not.
 */
async function _openPinnedInvestigation(t, ctx) {
  const wid = t.dataset ? t.dataset.wid : null;
  const item = wid ? _itemOf(BOARD.items, wid) : null;
  const id = item && item.cfg ? item.cfg.investigation : null;
  if (!id || id === '__none' || !ctx.activeArtistId) return false;
  const vm = await loadSavedInvestigationsVM(ctx.activeArtistId);
  if (!vm.read) return false;
  const rec = vm.investigations.filter((s) => s.id === id)[0] || null;
  if (!rec) return false;
  const seed = investigationSeed(rec);
  if (!seed) return false;
  if (rec.personaMissing) {
    showToast('warn', `“${rec.name}” was scoped to the persona “${rec.personaName}”, which no `
      + 'longer exists. It opens for the whole artist instead.');
  }
  await drillTo(ctx, {
    level: 'total',
    label: rec.name,
    route: 'explore',
    anchorId: rec.id,
    seed,
  });
  return true;
}

const boardVerbs = {
  edit: () => setEditing(!BOARD.editing),
  // 2026-09-27 optimize-16 edit-mode: the size chip opens the size MENU
  // (its own `data-pop`, pop-keys.js's `sizemenu:`) through the same ⓘ
  // popover engine every other board disclosure uses, rather than cycling
  // straight to the next size. The popover engine's OWN window-level click
  // listener already opens it — `TRIGGER_SELECTOR` now matches `[data-pop]`
  // (components/popover.js) — so this verb, like the plain `pop` verb below,
  // is a deliberate no-op: it exists only so the delegated dispatcher does
  // not warn about an unhandled `data-action="size"`.
  size: () => {},
  // The menu's own size rows (`popAction`, `sizemenu:`'s `size-pick` action).
  'size-pick': (t) => { closePopover(true); applyWidgetSize(t.dataset.wid, t.dataset.size); },
  remove: (t) => removeWidget(t.dataset.wid),
  config: (t) => {
    // Never outside edit mode, never from a dock preview. Both are already
    // true structurally, so these are the guards, not the UI.
    if (!BOARD.editing || (t.closest && t.closest('#dock'))) return;
    // "Edit Widget…" can arrive from the size menu — close it before the cfg
    // sheet opens, rather than stacking two disclosures over one card.
    closePopover(true);
    if (BOARD.cfgFor === t.dataset.wid) closeCfg(true); else openCfg(t.dataset.wid);
  },
  // 1.9 Plan D Task 8: What changed's tab, in the tile's head (view mode).
  // A view switch, not a change: remembered on the tile (`cfg.tab`, saved),
  // never pushed on the undo stack, and left out of the undo's board face.
  'desk-changed-tab': (t) => {
    const card = !t.dataset.wid && t.closest ? t.closest('[data-wid]') : null;
    const iid = t.dataset.wid || (card && card.getAttribute ? card.getAttribute('data-wid') : null);
    setViewKnob(iid, 'tab', t.dataset.value);
  },
  cfgset: (t) => {
    if (!BOARD.editing || (t.closest && t.closest('#dock'))) return;
    cfgSet(t.dataset.wid, t.dataset.k, t.dataset.v);
  },
  // B118 · the long-tail disclosure. It expands IN PLACE (the sheet is
  // re-rendered and re-placed, never re-opened), and focus stays where the
  // owner put it: on the control they just pressed, which after the re-render
  // is the row's "Show fewer" twin.
  cfgmore: (t) => {
    if (!BOARD.editing || (t.closest && t.closest('#dock'))) return;
    const k = t.dataset.k;
    if (!k || BOARD.cfgFor !== t.dataset.wid) return;
    BOARD.cfgExpand[k] = BOARD.cfgExpand[k] !== true;
    renderCfg();
    const el = cfgEl();
    const back = el ? el.querySelector('[data-action="cfgmore"][data-k="'
      + String(k).replace(/["\\]/g, '\\$&') + '"]') : null;
    if (back && typeof back.focus === 'function') {
      try { back.focus({ preventScroll: true }); } catch (_) { back.focus(); }
    }
    say(BOARD.cfgExpand[k] ? 'All options shown.' : 'Long options collapsed.');
  },
  add: (t) => addWidget(t.dataset.wid, undefined, t.dataset.size),
  // optimize-16 · U14: the gallery's S / M / L picker. Selecting a size only
  // re-draws the dock (preview + Add at that size); nothing is placed or saved.
  traysize: (t) => {
    const tpl = t.dataset ? t.dataset.wid : '';
    const size = t.dataset ? t.dataset.size : '';
    const def = tpl ? getWidget(tpl) : null;
    if (!def || def.sizes.indexOf(size) < 0) return;
    BOARD.traySize = { ...BOARD.traySize, [tpl]: size };
    rerenderDock();
    const d = doc();
    const back = d ? d.querySelector('[data-action="traysize"][data-wid="'
      + String(tpl).replace(/["\\]/g, '\\$&') + '"][data-size="' + String(size).replace(/["\\]/g, '\\$&') + '"]') : null;
    if (back && typeof back.focus === 'function') {
      try { back.focus({ preventScroll: true }); } catch (_) { back.focus(); }
    }
    say((def.tray || tpl) + ' preview set to ' + sizeName(size, true).toLowerCase() + '.');
  },
  reset: () => resetLayout(),
  chrome: (t) => setChrome(t.dataset.v),
  // B127: the category filter is a pop-up button now, so its event is `change`
  // and its value is `t.value`. The `data-v` form is still read first so a
  // button-shaped caller (a test, a future segmented control) keeps working —
  // the verb is about the VALUE, not about which control carried it.
  traycat: (t, ctx, eventType) => {
    if (eventType && eventType !== 'click' && eventType !== 'change') return;
    const v = (t.dataset && t.dataset.v) || t.value;
    if (!v) return;
    BOARD.trayCat = v;
    rerenderDock();
  },
  trayq: (t, ctx, eventType) => {
    if (eventType && eventType !== 'input') return;
    BOARD.trayQuery = t.value || '';
    rerenderDock();
  },
  // `pop`'s seat in PART 11's order (TODAY-REFINED.html:8343-8345). The verb
  // body is empty ON PURPOSE: the toggle is U-10's own (Today's artist menu,
  // which `pop` used to close, is gone since 1.9 Plan D Task 3). Registering it is what puts the ⓘ
  // inside the preamble at all — an unregistered action never reaches it. The
  // dock-preview refusal the artifact spells here (`if (!a.closest('#dock'))`)
  // is U-10's `[data-pop-inert]` guard, which `dock.js` stamps on every `.tprev`.
  pop: () => {},

  // The grip's CLICK is a no-op: pointerdown owns the drag (drag.js) and
  // keydown owns the carry (keymove.js). It is registered so the delegated
  // dispatcher has a handler for every action name this screen emits — an
  // unrouted data-action is the same dead promise as an unwired chip.
  grab: () => {},
  ws: (t, ctx) => switchWorkspace(t.dataset.ws, ctx),
  // Today WB I-2: OK on a board notice. Memory only; nothing is written.
  'board-notice-dismiss': (t) => dismissBoardNotice(t && t.dataset ? t.dataset.notice : null),
  'restore-alarm': () => {
    // The rail's escape hatch: put the error-carrying widget back, in edit mode
    // or out of it, at the TOP of the board where it cannot be missed.
    const first = visibleTpls().filter((id) => getWidget(id).alarm === 'error')[0];
    if (first && !_hasTpl(BOARD.items, first)) addWidget(first, 0);
  },
  // WAVE-B-2 · the posts strip's edge chevrons (owner request 2026-08-20). A
  // TWENTY-FIRST name in this vocabulary, and like `board-src` it is recorded
  // rather than absorbed: the artifact has no carousel, so there is nothing to
  // port and this is a new affordance the owner asked for.
  //
  // The verb does ONE thing — scroll the strip by one visible page — and leaves
  // the physics to the platform: `scrollBy({ behavior: 'smooth' })` is the same
  // momentum the trackpad gets, so a chevron press and a swipe land on the same
  // snap boundary rather than two different animations of one motion. No state
  // is stored (the DOM's own `scrollLeft` is the state; `latest-posts.js`'s
  // repaint carries it across cover warms), and nothing re-renders — a card
  // whose body was rebuilt to move a scroll offset would lose the offset it was
  // moving.
  'posts-page': (t) => {
    if (t.closest && t.closest('#dock')) return; // dock previews stay inert
    const card = t.closest && t.closest('.wcard');
    const strip = card ? card.querySelector('.pcar') : null;
    if (!strip) return;
    const page = strip.clientWidth || 0;
    if (!page) return;
    const dir = t.dataset && t.dataset.dir === 'prev' ? -1 : 1;
    if (typeof strip.scrollBy === 'function') {
      strip.scrollBy({ left: dir * page, behavior: 'smooth' });
    } else {
      strip.scrollLeft += dir * page;
    }
  },

  'task-toggle': (t) => { if (t.closest && t.closest('#dock')) return; taskToggle(t.dataset.tid); },
  'task-del': (t) => { if (t.closest && t.closest('#dock')) return; taskDelete(t.dataset.tid); },
  'task-clear': (t) => { if (t.closest && t.closest('#dock')) return; taskClearDone(); },

  // D-U20-1 · the card IS the door to the source of its data (owner request
  // 2026-08-14). Three preconditions, all the artifact's:
  //   · never in edit mode — a card being arranged is an object, not a door;
  //   · never when this click was CONSUMED by a dismissal;
  //   · never from a real link inside the body, which navigates itself.
  // `data-src` carries a ROUTE (see `board.js#sourceOf`); a template with no
  // honest source (`countdown` — a date has no source page) carries none and
  // its card is simply not a door.
  'board-src': async (t, ctx, eventType, event, pre) => {
    if (BOARD.editing) return;
    if (pre && pre.hadOpen) return;
    const from = event && event.target;
    if (from && from.closest && from.closest('a')) return;
    if (t.closest && t.closest('#dock')) return; // dock previews stay inert
    const route = t.dataset ? t.dataset.src : null;
    if (!route || !ctx) return;
    // Live look 2: the Journal is a zone (board.js SRC_JOURNAL), opened the
    // way Needs you's "Open" opens it.
    if (route === 'journal') { actions['today-journal-tasks'](t, ctx, 'click'); return; }
    // A pinned Explore question is a door to THAT QUESTION, not to Explore's
    // last state. Seeded through the same investigationSeed() Explore's own
    // "open a saved question" handler uses, so the two cannot drift on what
    // reproducing a question means (family, chips, persona scope, muted
    // platforms, segment). Everything else on the board keeps the plain
    // navigate below.
    if (t.dataset && t.dataset.tpl === 'explore-pin') {
      const handled = await _openPinnedInvestigation(t, ctx);
      if (handled) return;
    }
    await navigateTo(ctx, route, {
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function'
        ? ctx._rerenderWithLoad()
        : undefined),
    });
  },

  // Cold-usability send-back item 1 (owner audit, 2026-08-27) — THE START-HERE
  // STRIP'S THIRD DOOR. On a thin board (view.js's `startHereStripHTML`) the
  // strip names three data doors in reading order: Capture (a plain
  // `data-route="connections"`), Import CSV (the existing global `open-import`
  // action), and Report. Report has no route of its own — it is the Report
  // SEGMENT inside Explore (screens/explore/families.js) — so it needs the
  // same two-step door settings/sections/data.js's `sn-open-export` already
  // opens: seed `ctx.exploreSeg` BEFORE navigating, so Explore's own render
  // sees the segment already in place on its first paint. Mirrored verbatim
  // rather than reused because that handler is registered route-scoped to
  // 'settings' (core/events.js's route-scoped registry) and this board needs
  // its own 'today'-scoped entry for the same destination.
  'today-open-report': async (t, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx) return;
    ctx.exploreSeg = 'report';
    await navigateTo(ctx, 'explore', {
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function'
        ? ctx._rerenderWithLoad()
        : undefined),
    });
  },
};

// The exported registry: every verb above, wrapped in the PART 11 preamble.
export const boardActions = Object.keys(boardVerbs).reduce((out, act) => {
  out[act] = withSupersession(act, boardVerbs[act]);
  return out;
}, {});

/**
 * boardEscape() → true when Escape was consumed.
 *
 * THE UNWIND LADDER, SHALLOWEST FIRST, and the order is the contract:
 *   config sheet > popover > keyboard carry > pointer drag > edit mode.
 * Today has no artist menu of its own (1.9 Plan D Task 3), so no rung sits
 * above the sheet.
 *
 * THE SHEET RUNG IS REACHABLE ONLY BECAUSE OF U-10's SEAM AMENDMENT. While the
 * popover bound Escape in capture phase with `stopPropagation()`, this ladder
 * never ran with a popover open, so the artifact's own reason for putting the
 * sheet first — ":8266-8273: a reason popover opened from INSIDE it is anchored
 * to a chip the sheet is about to remove" — was unreachable by exactly the one
 * gesture that produces it (open the sheet, click a disabled knob's ⓘ, Escape).
 * The popover's window-bubble actor runs last; this handler runs on
 * `document` and `stopPropagation()`s the press it consumed.
 *
 * SINCE 1.9 PLAN B (Task 12) a PRESSED popover is a layer on the focus stack
 * (core/focus-layers.js), and the stack takes its Escape ahead of this
 * handler: it closes the popover (the top-most surface) and consumes the key,
 * so this ladder never sees that press. The `isPopoverOpen()` rung below now
 * serves hover peeks only (components/popover.js header, "ESCAPE").
 */
export function boardEscape() {
  if (BOARD.cfgFor) { closePopover(true); closeCfg(true); return true; }
  if (isPopoverOpen()) { const t = closePopover(); if (t && t.focus) t.focus(); return true; }
  if (isCarrying()) { cancelKeyMove(false, boardApi); return true; }
  if (isDragging()) { cancelDrag(); return true; }
  if (BOARD.editing) { setEditing(false); return true; }
  return false;
}

/**
 * mountBoard(vm) — the board island's `onAdopt`. Runs after every screen render
 * that put a board on the page: (re)binds the pointer gesture to the FRESH node,
 * scales the tray previews, and hands the popover engine the live item list so
 * a `w:<iid>` ⓘ resolves against what is actually placed.
 */
/** The popover context: the live item list plus the header's status facts. */
function popContextFor(vm) {
  return {
    items: BOARD.items,
    integrity: vm && vm.integrity,
    advisory: vm && vm.advisory,
    findings: vm && vm.findings,
    // 1.9 Plan D Task 4: the desk tiles' source cards, by reference, so a
    // card a settle patch registers is found when its trigger is pressed.
    sourceCards: deskSourceCards(),
  };
}

export function mountBoard(vm) {
  RAIL_VM = vm || null;
  const b = boardEl();
  if (!b) return;
  // U-10 mounts `#pop` on `document.body` and binds its delegated
  // listeners ONCE; the call is idempotent and its own contract says it is
  // "safe to call from every screen's boot". Nothing in `app.js` boots it
  // today (the only reference anywhere is a comment in geo-map.js saying so),
  // so a screen that emits `data-action="pop"` and does not call this ships a
  // board full of ⓘ that answer nothing. Called here rather than in `load()`
  // because a re-render without a reload must still find the node mounted.
  initPopover();
  b.style.setProperty('--cols', currentCols());
  // A full-page render has just put a board in the document; record the layout
  // it shows so a settle arriving after it compares against THIS board and not
  // whatever `rerenderBoard()` last painted.
  notePainted();
  afterBoardPaint();
  bindBoardDrag(b, boardApi);
  setPopoverContext(popContextFor(vm));
  scalePreviews(doc());
  fitDock();
  bindBoardWindowListeners();
}

let winBound = false;
let rzTimer = null;

function bindBoardWindowListeners() {
  if (winBound) return;
  winBound = true;
  const d = doc();
  if (!d) return;

  // Scroll and resize MOVE the sheet, they do not dismiss it. It leaves only
  // when its ANCHOR leaves — removed from the board, or scrolled out of the
  // canvas entirely.
  const onResize = () => {
    // B108: the rail's available height changes with every scroll (sticky) and
    // every resize. One rect read, one custom property write, no re-render.
    fitDock();
    if (BOARD.cfgFor) {
      const trig = cfgTrigger(BOARD.cfgFor);
      const scroller = d.querySelector('#sa-board-page');
      const st = cfgAnchorState(trig, scroller);
      if (st === 'gone' || st === 'offscreen') closeCfg();
      else positionCfg(cfgEl(), trig);
    }
    clearTimeout(rzTimer);
    rzTimer = setTimeout(() => {
      repackIfNeeded();
      scalePreviews(d);
      if (BOARD.cfgFor) renderCfg();
    }, 90);
  };
  globalThis.addEventListener('resize', onResize);
  globalThis.addEventListener('scroll', onResize, true);

  // The keyboard carry. Bound once at the document level; `handleBoardKey`
  // refuses unless focus is actually on a grab handle, so it can never swallow
  // a keystroke meant for a field elsewhere on the page.
  // C2 · THE TASK FIELD. It is the only text input inside a widget on this
  // board, so it gets exactly two listeners and no new machinery
  // (TODAY-REFINED.html:8404-8419). The artifact binds them to `#board`; this
  // renderer binds them at the document and scopes them to `#sa-board .tkin`,
  // because `#app.innerHTML` is replaced on every render and a listener bound
  // to the board node would have to be re-bound on every pass. The inert dock
  // preview is out of reach structurally (it is `#dock`, not `#sa-board`) as
  // well as by the `disabled` guard.
  //
  //   · `input` keeps the draft on BOARD, because rerenderBoard() rebuilds the
  //     card wholesale and would otherwise throw away half-typed text every
  //     time something else on the board re-rendered.
  //   · `keydown` commits on Enter and abandons the draft on Escape. Escape is
  //     STOPPED here rather than allowed to bubble to the global unwind, so
  //     clearing a half-typed task does not also leave edit mode.
  d.addEventListener('input', (e) => {
    if (!BOARD.ready) return;
    const inp = e.target && e.target.closest ? e.target.closest('#sa-board .tkin') : null;
    if (inp) BOARD.taskDraft = inp.value || '';
  });

  d.addEventListener('keydown', (e) => {
    if (!BOARD.ready) return;
    const tkin = e.target && e.target.closest ? e.target.closest('#sa-board .tkin') : null;
    if (tkin && !tkin.disabled) {
      if (e.key === 'Enter') { e.preventDefault(); taskAdd(tkin.value); return; }
      if (e.key === 'Escape' && tkin.value) {
        e.preventDefault();
        e.stopPropagation();
        tkin.value = '';
        BOARD.taskDraft = '';
        say('Draft cleared.');
        return;
      }
    }
    if (e.key === 'Escape') {
      if (boardEscape()) { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    handleBoardKey(e, boardApi);
  });

  // The CLICK-AWAY half of PART 11 (TODAY-REFINED.html:8305-8331). A click that
  // lands nowhere closes the popover and the sheet — but a
  // click INSIDE any of them does not. The sheet is a dialog whose whole
  // surface is interactive, so it is excluded explicitly.
  d.addEventListener('click', (e) => {
    if (!BOARD.ready) return;
    // Widget bodies carry real links. While the board is being arranged the
    // widgets are objects, not reading surfaces, so a drop that lands on a link
    // must not navigate out of the editor.
    if (BOARD.editing && e.target.closest && e.target.closest('#sa-board a[href]')) e.preventDefault();
    if (e.target.closest && e.target.closest('[data-action]')) return;
    if (e.target.closest && (e.target.closest('#cfg') || e.target.closest('#pop'))) return;
    closePopover();
    if (BOARD.cfgFor) closeCfg();
  });
}

export { BOARD as _BOARD, setEditing as _setEditing, addWidget as _addWidget, boardApi as _boardApi };
