// components/command-palette.js — W-INT-5 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 5 NAVIGATE, §7 W-INT-5). The command palette + the `?` keyboard
// cheat-sheet + session-once coach-marks — the NAVIGATE meta-layer that ties
// the other four verbs together and makes the whole grammar discoverable
// without a manual (spec §4).
//
// Architecture (mirrors components/lens.js and components/compare-tray.js
// byte-for-byte): state lives on `ctx.palette` (a plain object) and
// `ctx.shortcutSheetOpen` (a bool) — both drive the NORMAL repaint, no
// bespoke DOM listener beyond the ONE sanctioned ⌘K/Ctrl+K document keydown
// (wired in app.js, since a global hotkey has no element to delegate
// through — spec §2 V5's own justification). Every other interaction
// (typing, arrow-nav, Enter, Esc, item click) routes through the EXISTING
// delegated data-action dispatcher, exactly like every other screen.
//
// Islands note (identical posture to lens.js): the spec allows the palette
// input to ride a `focus` island ONLY once T-ISL-4 lands. It has NOT
// (grep-verified: only 'counter'/'chart' are registered via
// registerIslandType as of this unit) — so this component emits NO
// `data-island` attribute and relies entirely on the plain ctx-driven
// re-render + scroll-keeper's existing focus/caret preservation (the SAME
// mechanism `geo-search`/`explore-save-name` already use for a per-keystroke
// re-render — see core/scroll-keeper.js's snapshotFocus/restoreFocus). A
// future unit MAY add island attributes once T-ISL-4 ships; not required.
//
// No new fetch, ever (G6 — full-catalog fuzzy search across UN-loaded
// entities — is explicitly deferred to Phase 5, spec §6/§7). The index is
// built from core/nav-index.js's buildNavIndex(), which only reads what is
// ALREADY in memory/localStorage (state.discography, Explore's saved views
// via the pre-existing sa_explore_views key).
//
// Renderer law: vanilla JS/ESM, pure `*Html()` strings, no DOM, no fetch.
// escapeHtml() every interpolated value — entity labels (release titles,
// saved-view names) originate from backend/scraper data or user free-text.
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { registerActions, getRegisteredAction } from '../core/events.js';
import { openJournalFor } from '../screens/journal/adapter.js';
import {
  buildReleaseEntries, buildPostEntries, cmdkSearch, cmdkSuggested,
} from '../core/nav-index.js';
import { browseGroups } from '../screens/explore/ask.js';
import { pinsForArtist } from '../adapters/pins-adapter.js';
import { JOURNAL_ENABLED } from '../screens/journal/flag.js';
import { drillTo } from '../adapters/drill.js';
import { navigateTo } from '../router/index.js';
// 2026-09-25 optimize-16 w1e (unit 1.5): the palette's 'New goal…' and 'Pin
// this' entries (core/nav-index.js STUB_ACTION_ENTRIES — listed only once an
// action of that name is registered). Importing the goal editor registers
// 'goal-new'; 'pin-this' is registered at the foot of this file.
import './goal-editor.js';
import { addPin, removePin, pinTargetFrom } from '../adapters/pins-adapter.js';
import { whereThisLivesWords } from './where-this-lives.js';
import { showToast } from '../core/toast.js';
import { registerTablist } from './liquid-indicator.js';
// 2026-09-27 optimize-16 w2c (unit 2.7, "Ask as an action"): a typed question
// lists the matching questions with their computed teaser (kind 'question'),
// and Return opens the answer sheet over the current screen.
import { openAnswerSheet } from './answer-sheet.js';
import { questionEntries, teaserText } from '../screens/explore/ask-sheet-model.js';
import { cachedAnswer, ensureAskCache, askLists, TEASER_FAMILIES, cachedFamily, ensureAskFamily } from '../screens/explore/ask-cache.js';
// 2026-09-27 optimize-16 cmdk: notes/tasks and curators are Things.
import { journalNotesCached, journalNotesForSearch } from '../screens/journal/adapter.js';
import { pitchingVM } from '../screens/explore/families/pitching.js';
import { paramsForFamily } from '../screens/explore/answer.js';

// U6.7 · THE ACTIVE ROW GLIDES, on the same engine as the top nav.
//
// The defect: the highlight SNAPS between rows on every ↑/↓ step, because the
// rows are rebuilt from a string on every render and the highlight is the
// row's own background — two different nodes, nothing to interpolate on. The
// fix is the one this repo already owns: the tint moves onto ONE persistent
// element (`.pal-liquid`) that the engine drives, on the VERTICAL axis.
//
// THREE THINGS THIS LIST NEEDS THAT A TABLIST DOES NOT:
//
//  1 · `keys` — ↑/↓ move the selection WITHOUT dispatching a click, so the
//      engine's click-capture arming would never fire. `keyScope` is the
//      DIALOG, not the listbox: the arrow keys land on the search input, which
//      is the listbox's sibling.
//  2 · `keyAttr` — `data-pal-key` (see `_entryKey`), because a filtered list's
//      row index is not an identity.
//  3 · `stableListOnly` — the travel/snap classification for a list whose
//      MEMBERSHIP changes. An arrow step inside a settled list travels; a
//      filter re-render (different rows, or an active row that no longer
//      exists) snaps. See the engine's own note at the gate.
//
// The listbox is TRANSIENT — it exists only while the palette is open. The
// engine already tolerates a missing container (it forgets its geometry and
// the next appearance snaps), which is exactly the honest behaviour here: a
// palette that just opened did not slide its highlight in from anywhere.
registerTablist({
  id: 'palette-rows',
  selector: '.pal-listbox',
  itemSelector: '.pal-item',
  currentAttr: 'aria-selected',
  currentValue: 'true',
  keyAttr: 'data-pal-key',
  keys: ['ArrowDown', 'ArrowUp'],
  keyScope: '.pal-dialog',
  stableListOnly: true,
  indicatorClass: 'pal-liquid',
  axis: 'y',
});

export const PALETTE_INPUT_ID = 'sa-palette-search';
const COACH_KEY = 'sa_grammar_seen';


// ── Coach-marks (session-once, dismissible; spec §4.2) ──────────────────────
// A tiny persisted Set of coach-mark ids the user has already dismissed/seen
// this browser profile — mirrors every other sa_* localStorage convention in
// this codebase (try/catch guarded, tolerant JSON parse, never throws).
export function loadSeenCoachMarks() {
  try {
    const raw = localStorage.getItem(COACH_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string') : []);
  } catch (_) {
    return new Set();
  }
}

export function markCoachSeen(id) {
  if (!id) return;
  try {
    const seen = loadSeenCoachMarks();
    seen.add(id);
    localStorage.setItem(COACH_KEY, JSON.stringify(Array.from(seen)));
  } catch (_) { /* best-effort — a coach-mark re-showing once is harmless */ }
}

// ── U-LC1 (Liquid Command) · scope satellites ───────────────────────────────
// Screens ⌘1 / Artists ⌘2 / Platforms ⌘3 / Actions ⌘4 — the owner's domain
// adaptation of Spotlight's satellite scope buttons (APPLE-MOTION-SPEC.md §1.2,
// §5 mapping row). `kinds` names which core/nav-index.js entry `kind`s the
// scope narrows the live result set to — A297's rule applies here exactly as
// it does to the placeholder copy: a satellite may only promise what the index
// actually holds. `nav-index.js` builds 'route', 'command', 'verb', 'release'
// and (H-2 fix) 'post' — and carries NOTHING for an
// artist or a platform (no such entry kind exists, and this unit is
// explicitly presentation/motion-only: it must not touch nav-index.js's
// indexing logic). So Artists and Platforms map to an EMPTY kind set on
// purpose — clicking either satellite honestly shows "not indexed yet" rather
// than silently falling back to the unscoped list (which would look like the
// satellite did nothing) or fabricating a match. Recorded as a residual for
// director review (see the unit's return notes) rather than worked around.
// w1d (2026-09-25 optimize-16, DESIGN-1.6 §5.1 "Palette"): Artists now holds
// the "Switch to {artist}" / "Edit {artist}…" entries (kind 'artist'), and
// Actions also holds the shell's action entries (New note / task, Show
// activity, and the 1.5 stubs once they are registered).
// 2026-09-27 optimize-16 cmdk: the scope satellites are REMOVED (⌘K no
// longer navigates; artist switching lives on ⌘⇧A). The export stays empty so
// app.js's ⌘1..⌘4 branch is inert without an app.js change.
export const PALETTE_SCOPES = [];

function _scopeDef(id) {
  return id ? PALETTE_SCOPES.find((s) => s.id === id) || null : null;
}

// The SAME base list paletteResults() already computes, narrowed to the
// active scope's kinds — never a second query engine. `paletteResults`'s own
// signature/contract is untouched (tests import it by name); this is an
// additive wrapper so scope-aware call sites (the view, the execute action,
// app.js's arrow-nav/Enter) all agree on the SAME filtered set Enter would
// actually run against.
export function paletteScopedResults(ctx) {
  const results = paletteResults(ctx);
  const def = _scopeDef(ctx && ctx.palette && ctx.palette.scope);
  if (!def) return results;
  return results.filter((e) => def.kinds.includes(e.kind));
}

// ── U-LC1 · two-phase Escape (evaporate → retract) ──────────────────────────
// APPLE-MOTION-SPEC.md §1.4 / LIQUID-COMMAND-HANDOFF.md U-LC1: a live query
// clears through content-evaporates-then-container-retracts while the palette
// STAYS open; a second Escape (or an Escape with an already-empty query) hands
// off to closePalette()'s existing full-close path — the box-level travel
// app.js's TRANSIENT_SURFACES family already drives via materialize.js. This
// module never forks a second dismissal mechanism: it only decides WHEN to
// call closePalette() vs. when to run its own internal (in-box) content
// choreography first.
let _clearTimers = [];

function _cancelClearTimers() {
  for (const id of _clearTimers) clearTimeout(id);
  _clearTimers = [];
}

function _reducedMotion() {
  return typeof matchMedia === 'function' && !!matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * A duration TOKEN, in milliseconds — the SAME posture components/
 * liquid-indicator.js's `readDurMs` uses, and for the same two reasons.
 *
 *  1 · IT IS HOW THE MOTION PROFILE REACHES A JS-DRIVEN CHOREOGRAPHY.
 *      Live-QA send-back defect 8: this state machine ran a hardcoded
 *      60ms/200ms while `html[data-motion="instant"]` had already zeroed the
 *      matching CSS durations — so under the Instant skin the list blanked for
 *      380ms with no animation to explain it. Reading the token means Calm,
 *      Lively and Instant all govern the machine, and Instant (every
 *      `--dur-pal-*` = 0s) collapses it to the same single synchronous
 *      mutation OS-level reduced motion already took.
 *  2 · There is deliberately no numeric fallback. An unresolvable token
 *      resolves to 0, which routes straight down the instant path — the safe
 *      direction.
 *
 * prefers-reduced-motion is consulted first and wins, exactly as it does in
 * liquid-indicator.js and materialize.js: 00-base.css's reduced-motion block
 * floors CSS animations but cannot zero a custom property.
 */
function _durMs(prop) {
  if (_reducedMotion()) return 0;
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return 0;
  const root = document.documentElement;
  if (!root) return 0;
  let raw = '';
  try { raw = String(getComputedStyle(root).getPropertyValue(prop) || '').trim(); } catch (_) { return 0; }
  if (!raw) return 0;
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  // 1.9 F3: Instant's speeds are 0.001ms (so transitionend still fires);
  // anything under a millisecond is no motion at all.
  const ms = /ms\s*$/i.test(raw) ? n : n * 1000;
  return ms < 1 ? 0 : ms;
}

/**
 * The palette's own repaint. A keystroke, an arrow step, a scope change and
 * each Escape phase all change NOTHING outside this surface, so they patch the
 * mounted palette in place (components/palette-mount.js) instead of paying for
 * a whole-app `#app.innerHTML` swap — the 85–120ms-per-keystroke stall
 * live-QA measured (send-back defects 1 and 5). `ctx._render` stays the
 * fallback for any caller that has no palette-scoped painter wired (tests,
 * and any future ctx shape).
 */
function _paint(ctx) {
  if (ctx && typeof ctx._renderPalette === 'function') { ctx._renderPalette(); return; }
  if (ctx && typeof ctx._render === 'function') ctx._render();
}

/**
 * escapePalette(ctx) — the Escape state machine. Mutates ctx.palette only;
 * the CALLER (app.js's keydown floor) is responsible for the render that
 * follows the synchronous branch, exactly like every other keyboard-floor
 * mutation in that file (`_keyboardRender()` stamps the typing-guard clock,
 * which the two async follow-up phases below rely on staying fresh for —
 * both fire well under the guard's 800ms window). The two timer-driven
 * phases call `ctx._render()` directly, same posture as
 * `_transientDismiss`'s own onDone re-entry.
 */
export function escapePalette(ctx) {
  if (!ctx.palette) return;
  const midClear = ctx.palette.dismissPhase != null;
  if (midClear || !ctx.palette.query) {
    // Second Escape (interrupts whichever phase is running), or the query is
    // already empty: full close, fast — closePalette() cancels any pending
    // timer itself, so a stale phase can never fire into a closed palette.
    closePalette(ctx);
    return;
  }
  _cancelClearTimers();
  const evaporateMs = _durMs('--dur-micro');
  const retractMs = _durMs('--dur');
  ctx.palette = { ...ctx.palette, dismissPhase: 'evaporating' };
  if (!(evaporateMs > 0) || !(retractMs > 0)) {
    // Collapse straight to the settled, emptied state — no intermediate phase
    // for the user to watch. This is the OS reduced-motion path AND the
    // Instant motion skin's path (send-back defect 8): both zero the tokens
    // above, and both must produce the same instant crossfade rather than a
    // state machine ticking through invisible phases.
    ctx.palette = {
      ...ctx.palette, query: '', activeIndex: 0, dismissPhase: null, justGrew: false,
    };
    return;
  }
  const t1 = setTimeout(() => {
    if (!ctx.palette || ctx.palette.dismissPhase !== 'evaporating') return; // interrupted
    // THE QUERY IS NOT CLEARED YET, AND THAT IS THE WHOLE RETRACTION.
    //
    // §1.4: "Row content EVAPORATES first… (2) the EMPTIED CONTAINER retracts
    // upward into the pill." An emptied container still has to HAVE the height
    // it is retracting FROM. Clearing the query here removed the rows outright,
    // so the container dropped to its 16px floor in a single frame and then sat
    // there for the whole 190ms beat with nothing left to animate — measured
    // live: `growH` 89 → 16 at the phase edge, then 16 for thirteen straight
    // frames. What the eye should see is the vessel sweeping closed.
    //
    // So the rows stay RENDERED and stay INVISIBLE (the evaporate keyframe's
    // `both` fill holds them at opacity 0 through this phase), the container's
    // max-height animates down over them, and the query is cleared at the END —
    // where the empty-query list then returns with its own entrance. The FIELD
    // still reads empty from the first phase onward: `commandPaletteHtml` emits
    // an empty `value=` for the whole dismissal, so the caret clears when the
    // content evaporates, which is what the user asked Escape for.
    ctx.palette = { ...ctx.palette, dismissPhase: 'retracting' };
    _paint(ctx);
    const t2 = setTimeout(() => {
      if (!ctx.palette || ctx.palette.dismissPhase !== 'retracting') return; // interrupted
      // THE RETRACT LANDS CLOSED, AND THE EMPTY-QUERY LIST COMES BACK AS AN
      // ENTRANCE (send-back defect 4). Clearing the phase alone re-rendered
      // the full unscoped list into a container that had just collapsed to
      // 16px — 395.5px and eleven rows appearing in a single frame, the
      // "retract snap-back" live-QA filmed. `justGrew` hands that render the
      // same downward-growth keyframe a first result set gets, so the vessel
      // that just emptied itself visibly refills instead of popping.
      ctx.palette = {
        ...ctx.palette, query: '', activeIndex: 0, dismissPhase: null, justGrew: true,
      };
      _paint(ctx);
    }, retractMs);
    _clearTimers.push(t2);
  }, evaporateMs);
  _clearTimers.push(t1);
}

// ── U-LC1 · ⌘1..⌘4 scope accelerators (director addendum item 1) ────────────
// PALETTE-OPEN-ONLY, wired from app.js's existing `state.palette.open` keydown
// block rather than as a global document-capture branch — accelerators live
// with the surface that advertises them, and the blast radius stays inside the
// palette. Exported (rather than app.js reaching for PALETTE_SCOPES directly)
// so the digit→scope mapping has exactly one owner: the same array the
// satellites, the filter tabs and the hint chips are all built from.
//
// Returns true when the key was a scope accelerator and the state changed —
// the caller repaints — and false for every other key, so the surrounding
// keydown ladder is unchanged for anything this does not claim.
export function paletteScopeShortcut(ctx, key) {
  if (!ctx || !ctx.palette || !ctx.palette.open) return false;
  const def = PALETTE_SCOPES.find((s) => s.key === key);
  if (!def) return false;
  // Same toggle semantics the satellite click has: pressing the ACTIVE scope's
  // accelerator returns to unscoped, so there is a way back to "everything"
  // without reaching for the mouse.
  const next = ctx.palette.scope === def.id ? null : def.id;
  ctx.palette = {
    ...ctx.palette, scope: next, activeIndex: 0, justGrew: false,
  };
  return true;
}

// ── Palette state helpers ────────────────────────────────────────────────────
// `ctx.palette` shape: { open, query, activeIndex, scope, dismissPhase,
// justGrew } | null. null = closed. `scope`: null | one of PALETTE_SCOPES'
// `id`s. `dismissPhase`: null | 'evaporating' | 'retracting' (see
// escapePalette above). `justGrew`: true for exactly the one render where the
// result list transitions from empty to non-empty (the 'palette-search'
// action below is the only writer — see its own comment for why the flag
// lives there and not in the view).
export function openPalette(ctx) {
  _cancelClearTimers();
  ctx.palette = {
    open: true, query: '', activeIndex: 0, scope: null, dismissPhase: null, justGrew: false,
  };
  ctx.shortcutSheetOpen = false; // opening the palette always supersedes the sheet
  // w2c (unit 2.7): warm the question teasers for the active artist. Local
  // reads, once per artist (screens/explore/ask-cache.js); the open palette
  // repaints itself when they land so the teasers fill in.
  if (ctx.activeArtistId) {
    ensureAskCache(ctx)
      .then(() => { if (ctx.palette && ctx.palette.open) _paint(ctx); })
      .catch(() => { /* rows say "Reading…" / nothing; never a guessed figure */ });
    // 2026-09-27 optimize-16 cmdk: warm the Things that live outside memory —
    // the Journal (one read-only list, cached for the session) and the
    // pitching family (curator names; the ask cache's own once-per-artist read).
    const repaintIfTyping = () => { if (ctx.palette && ctx.palette.open && ctx.palette.query) _paint(ctx); };
    if (JOURNAL_ENABLED && !journalNotesCached(ctx.activeArtistId)) {
      journalNotesForSearch(ctx.activeArtistId).then(repaintIfTyping, () => {});
    }
    if (cachedFamily(ctx, 'pitching') === undefined) {
      Promise.resolve().then(() => ensureAskFamily(ctx, 'pitching')).then(repaintIfTyping, () => {});
    }
  }
}

/** Curators already in memory: Music's Pitch-ROI VM and the Ask pitching read. */
function _curatorsOf(c) {
  const out = [];
  if (c.pitchRoi && Array.isArray(c.pitchRoi.curators)) out.push(...c.pitchRoi.curators);
  try {
    const raw = cachedFamily(c, 'pitching');
    if (raw && !raw.unread) {
      const v = pitchingVM(raw, paramsForFamily('pitching', { view: 'concentration' }));
      if (v && v.concentration && Array.isArray(v.concentration.top)) out.push(...v.concentration.top);
    }
  } catch (_) { /* nothing extra */ }
  return out;
}

export function closePalette(ctx) {
  _cancelClearTimers();
  ctx.palette = null;
}

export function toggleShortcutSheet(ctx) {
  if (ctx.palette) ctx.palette = null; // one overlay at a time (single-open invariant, spec §3)
  ctx.shortcutSheetOpen = !ctx.shortcutSheetOpen;
}

// Compute the live filtered entry list for the current query — the SAME
// pure function the view and the Enter-key executor both call, so what's
// rendered and what Enter executes can never disagree.
// U1.1 (audit F-17): the palette now indexes routes THIS user can actually
// reach — role-gated and generation-gated (core/nav-index.js's
// buildRouteEntries owns the four rules). Both values are read from ctx with
// the SAME fallbacks the rest of the app uses ('admin' / 'artist'), and each is
// read two ways because this function is called with two ctx shapes: the raw
// `state` object (app.js's ⌘K keyboard floor, :3025/:3035) and a screen ctx
// (the registered 'palette-execute' / 'palette-query' actions). state carries
// `state.workspace.role` / `state.profile.modeId`; a screen ctx built by
// ctx/build-ctx.js may carry the already-derived `workspaceRole` /
// `profileModeId` instead (screens/admin/index.js derives the former exactly
// this way). Checking the derived key first and the raw path second means
// neither shape falls through to the default by accident.
export function paletteResults(ctx) {
  return paletteView(ctx).flat;
}

// ── 2026-09-27 optimize-16 cmdk · the view model ────────────────────────────
const RECENT_KEY = 'sa_cmdk_recent';
const RECENT_KINDS = new Set(['question', 'release', 'post', 'pin', 'note', 'curator']);

function _artistNameOf(c) {
  if (c.artistName) return c.artistName;
  const list = c.workspace && Array.isArray(c.workspace.artists) ? c.workspace.artists : [];
  const hit = list.find((a) => a && a.id === c.activeArtistId);
  return hit && hit.name ? hit.name : null;
}

/** ≤3 recently opened items for this artist (this Mac only). */
export function loadRecent(artistId) {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    return (Array.isArray(raw) ? raw : []).filter((e) => e && e.artistId === (artistId || null)).slice(0, 3);
  } catch (_) { return []; }
}

export function rememberRecent(artistId, entry) {
  if (!entry || !RECENT_KINDS.has(entry.kind) || entry.suggestion || entry.family === null) return;
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    const list = Array.isArray(raw) ? raw : [];
    const keep = {
      artistId: artistId || null, kind: entry.kind, id: `recent:${entry.id}`, label: entry.label,
      sublabel: entry.sublabel || '', family: entry.family, params: entry.params, focus: entry.focus || null,
      text: entry.text || '', releaseId: entry.releaseId, postId: entry.postId, route: entry.route,
      noteId: entry.noteId, noteKind: entry.noteKind, curatorName: entry.curatorName,
    };
    const next = [keep, ...list.filter((e) => !(e && e.id === keep.id && e.artistId === keep.artistId))].slice(0, 30);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch (_) { /* best-effort */ }
}

function _catalog(c) {
  try { return browseGroups(askLists(c)).flatMap((g) => g.items); } catch (_) { return []; }
}

function _teaser(c, e) {
  if (e.kind !== 'question' || !e.family) return e.sublabel || '';
  const a = cachedAnswer(c, e.family, e.params);
  if (a === undefined) {
    const cache = c.askCache || {};
    const reading = (cache.pending && cache.pending[e.family]) || (cache.status === 'loading' && TEASER_FAMILIES.includes(e.family));
    return reading ? 'Reading…' : (e.sublabel || '');
  }
  if (a === null) return e.sublabel || '';
  return teaserText(a, e.family) || e.sublabel || '';
}

/**
 * paletteView(ctx) → { sections:[{ id, label, items }], flat:[entry], none, empty }.
 * Empty query: Suggested (3, from this week's unusual moves) + Recent (≤3).
 * Typed: Top hit, then Answers / Things / Actions (only when non-empty), ≤8
 * rows. Below every threshold: `none` with the nearest two questions.
 */
/**
 * 2026-09-27 optimize-16 — the palette's LAST row, always: the door to the
 * Questions library (Go › All questions, ⇧⌘K). It runs the delegated
 * `questions-open` action (components/answer-sheet.js).
 */
export const BROWSE_QUESTIONS_ENTRY = Object.freeze({
  kind: 'action', id: 'browse-questions', label: 'Browse all questions ›', keys: '⇧⌘K',
  action: 'questions-open', data: Object.freeze({}), iconName: 'sparkles',
});

function _withBrowse(view) {
  const sections = view.sections.concat([{ id: 'browse', label: '', items: [BROWSE_QUESTIONS_ENTRY] }]);
  return { ...view, sections, flat: view.flat.concat([BROWSE_QUESTIONS_ENTRY]) };
}

export function paletteView(ctx) {
  const v = _paletteViewCore(ctx);
  return ctx && ctx.activeArtistId ? _withBrowse(v) : v;
}

function _paletteViewCore(ctx) {
  const c = ctx || {};
  const q = String((c.palette && c.palette.query) || '');
  const artist = _artistNameOf(c);
  const catalog = c.activeArtistId ? _catalog(c) : [];
  const decorate = (e) => ({ ...e, sublabel: _teaser(c, e) });
  if (!q.trim()) {
    const brief = c.todayBoard && c.todayBoard.brief;
    const wc = brief && brief.whatChanged ? brief.whatChanged : null;
    const cards = wc ? [wc.top, ...(wc.more || [])].filter(Boolean)
      .filter((cd) => !cd.artistName || !artist || cd.artistName === artist) : [];
    const suggested = c.activeArtistId ? cmdkSuggested(cards, catalog, { artist }).map(decorate) : [];
    // A recent row that repeats a Suggested question is shown once (as Suggested).
    const qKey = (e) => (e.kind === 'question' ? `q:${e.family}|${JSON.stringify(e.params || {})}` : `${e.kind}:${e.id}`);
    const sugKeys = new Set(suggested.map(qKey));
    const recent = loadRecent(c.activeArtistId).filter((e) => !sugKeys.has(qKey(e))).map(decorate);
    const sections = [
      { id: 'suggested', label: 'Suggested', items: suggested },
      { id: 'recent', label: 'Recent', items: recent },
    ].filter((x) => x.items.length);
    return { sections, flat: sections.flatMap((x) => x.items), none: null, empty: true };
  }
  const discoRel = buildReleaseEntries(c.discography || null).map((e) => ({ id: e.releaseId, title: e.label, sublabel: e.sublabel }));
  const askRel = (askLists(c).releases || []).map((r) => ({ id: r.id, title: r.title, sublabel: 'Release' }));
  const seen = new Set();
  const releases = [...discoRel, ...askRel].filter((r) => r && r.id && r.title && !seen.has(r.id) && seen.add(r.id));
  const posts = buildPostEntries(c.contentUniverse || null).map((p) => ({ ...p, caption: p.label }));
  let pins = [];
  try {
    pins = (c.activeArtistId ? pinsForArtist(c.activeArtistId) : []).map((p) => ({
      kind: 'pin', id: `pin-${p.id}`, pinId: p.id, label: p.label || 'Pinned item', sublabel: 'Pinned to Today', pin: p,
    }));
  } catch (_) { pins = []; }
  const r = cmdkSearch(q, {
    catalog, releases, posts, pins,
    artists: (c.workspace && Array.isArray(c.workspace.artists)) ? c.workspace.artists : [],
    artist,
    journal: !!(JOURNAL_ENABLED && c.activeArtistId),
    canCapture: c.collectRole !== 'reader',
    captureScope: c.captureScope === 'streaming' || c.captureScope === 'none' ? c.captureScope : 'full',
    notes: (JOURNAL_ENABLED && c.activeArtistId && journalNotesCached(c.activeArtistId)) || [],
    curators: c.activeArtistId ? _curatorsOf(c) : [],
  });
  if (!r.top) {
    const items = (r.none ? r.none.suggestions : []).map(decorate);
    return { sections: items.length ? [{ id: 'try', label: 'Try', items }] : [], flat: items, none: true, empty: false };
  }
  const sections = [{ id: 'top', label: 'Top hit', items: [decorate(r.top)] }]
    .concat(r.groups.map((g) => ({ id: g.id, label: g.label, items: g.items.map(decorate) })));
  return { sections, flat: sections.flatMap((x) => x.items), none: false, empty: false };
}

/** The question rows for `query` (see screens/explore/ask-sheet-model.js). */
export function paletteQuestions(ctx, query) {
  const c = ctx || {};
  if (!c.activeArtistId || String(query || '').trim().length < 3) return [];
  let artist = c.artistName || null;
  if (!artist && c.workspace && Array.isArray(c.workspace.artists)) {
    const hit = c.workspace.artists.find((a) => a && a.id === c.activeArtistId);
    artist = hit && hit.name ? hit.name : null;
  }
  try {
    return questionEntries(query, {
      ...askLists(c),
      artist,
      // undefined = still being read ("Reading…"); null = not read by ⌘K at
      // all (no teaser, never a guessed one).
      answerOf: (family, params) => {
        const a = cachedAnswer(c, family, params);
        if (a !== undefined) return a;
        const cache = c.askCache || {};
        const reading = (cache.pending && cache.pending[family])
          || (cache.status === 'loading' && TEASER_FAMILIES.includes(family));
        return reading ? undefined : null;
      },
    });
  } catch (_) {
    return [];
  }
}

// A297 — how many release entries the index actually holds right now. Same
// source buildNavIndex() reads (state.discography, Music's already-loaded VM),
// counted rather than re-derived so the placeholder can never claim a class of
// entry the list does not contain. No fetch: a null discography is 0, honestly.
export function _paletteReleaseCount(ctx) {
  return buildReleaseEntries((ctx && ctx.discography) || null).length;
}

// H-2 fix (cold-audit finding) — the post-entry sibling of the above, same
// honesty posture: a null/not-yet-loaded contentUniverse counts as 0, not a
// throw and not a fabricated figure.
export function _palettePostCount(ctx) {
  return buildPostEntries((ctx && ctx.contentUniverse) || null).length;
}

// ── Execute an entry — routes through the SAME mechanisms every mouse click
// already uses (router/index.js's navigateTo for routes, drillTo for
// entities, direct ctx mutation for verb hints) — never a second, parallel
// action path (spec §2 V5: "the palette is a keyboard front-door to the
// existing grammar, not a parallel path"). Returns a Promise (navigateTo/
// drillTo are both async) so the registered 'palette-execute' handler below
// can await it before deciding whether a fallback render is still needed.
// ────────────────────────────────────────────────────────────────────────
async function _executeEntry(ctx, entry) {
  if (!entry) return;
  const full = !!(ctx.palette && ctx.palette.full);
  rememberRecent(ctx.activeArtistId, entry);
  closePalette(ctx);
  if (entry.kind === 'route') {
    // The exact call the 'route' action branch (app.js) makes for a plain
    // nav click — REHOMED_ROUTES redirect + the shared clear block apply
    // identically, no second navigation mechanism invented for the palette.
    // U16 (2026-09-24 optimize-16): route entries now mirror the SIDEBAR, so
    // a row that names a sub-destination (Music › Pitching, Audience,
    // Reports…) seeds the same field the sidebar's own click seeds, in the
    // same afterClear slot app.js's 'route' branch uses.
    await navigateTo(ctx, entry.route, {
      afterClear: () => {
        if (entry.seg && entry.route === 'explore') ctx.exploreSeg = entry.seg;
        // w1d: a Settings page entry seeds the page the same way the
        // `data-route="settings" data-section` deep link does (app.js).
        if (entry.section && entry.route === 'settings') ctx.settingsSectionId = entry.section;
        if (entry.section && entry.route === 'music') {
          ctx.musicSection = entry.section;
          ctx.musicSectionSeed = true;
        }
      },
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
    });
    return { kind: 'handled' };
  }
  // w1d: an entry that runs an EXISTING delegated action (Switch to / Edit
  // {artist}…, Show activity, and the 1.5 stubs once registered). app.js
  // hands ctx `_dispatchAction`, which runs the same dispatcher a click does.
  if (entry.kind === 'action' || entry.kind === 'artist') {
    if (typeof ctx._dispatchAction === 'function') {
      await ctx._dispatchAction(entry.action, entry.data || {});
      return { kind: 'handled' };
    }
    return { kind: 'render' };
  }
  // w1d: New note / New task — the Journal's own door (screens/journal).
  if (entry.kind === 'journal') {
    openJournalFor({ kind: entry.journalKind === 'task' ? 'task' : 'note' }, ctx);
    return { kind: 'render' };
  }
  // w2c (unit 2.7): a question opens the answer sheet over the current
  // screen (components/answer-sheet.js); family null is the honest fallback.
  // 2026-09-27 optimize-16 cmdk: ⌘Return opens the full answer page.
  if (entry.kind === 'question' && full && entry.family && typeof ctx._dispatchAction === 'function') {
    openAnswerSheet(ctx, {
      family: entry.family, params: entry.params, focus: entry.focus, q: entry.label, text: entry.text,
    });
    await ctx._dispatchAction('ask-sheet-full', {});
    return { kind: 'handled' };
  }
  // 2026-09-27 optimize-16 cmdk: a note/task opens the Journal (a shell zone,
  // no navigation) filtered to its kind; a curator opens Music › Pitching with
  // the curator scorecards expanded — the same fields their own controls set.
  if (entry.kind === 'note') {
    ctx.journalOpen = true;
    ctx.journalFilterKind = entry.noteKind === 'task' ? 'task' : 'note';
    return { kind: 'render' };
  }
  if (entry.kind === 'curator') {
    ctx.musicSection = 'pitching';
    ctx.musicSectionSeed = true;
    ctx.pitchRoiCuratorsExpanded = true;
    await navigateTo(ctx, 'music', {
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
    });
    return { kind: 'handled' };
  }
  if (entry.kind === 'pin') {
    const pin = entry.pin || {};
    await navigateTo(ctx, pin.route || 'today', {
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
    });
    return { kind: 'handled' };
  }
  if (entry.kind === 'question') {
    openAnswerSheet(ctx, {
      family: entry.family, params: entry.params, focus: entry.focus, q: entry.label, text: entry.text,
    });
    return { kind: 'render' };
  }
  if (entry.kind === 'release') {
    await drillTo(ctx, {
      level: 'entity', label: entry.label, route: 'music', bypassNavigate: true,
      sectionKey: 'musicSection', section: 'release',
      seed: { currentReleaseId: entry.releaseId },
      anchorId: entry.releaseId,
    });
    return { kind: 'handled' };
  }
  // H-2 fix (cold-audit finding) — a post entry navigates to Content (the
  // real navigateTo(), same as a route entry) and seeds exactly the field
  // posts.js already reads to open the rail hero's selection
  // (screens/content/posts.js's `selectedCreative(cards, ctx.contentSel)`,
  // content/handlers.js's own `pick` action sets the same field the same
  // way). Seeded in `afterClear` — navigateTo's own hook, run after the
  // route-leave clear block and before the destination's load/render — so
  // ordering can never race whatever the outgoing route's clear block does.
  // `contentSection: 'library'` and `contentView: 'posts'` guarantee the post
  // lands on the pane built to show a selection rather than Comments or
  // whatever sub-view/view the reader last left Content on.
  if (entry.kind === 'post') {
    await navigateTo(ctx, 'content', {
      afterClear: () => {
        ctx.contentSection = 'library';
        ctx.contentView = 'posts';
        ctx.contentSel = entry.postId;
        ctx.contentLane = 'all';
      },
      rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
    });
    return { kind: 'handled' };
  }
  // S9 · U1 (excision): the `savedView` branch is DELETED. It seeded
  // `ctx.exploreConfig`/`ctx.exploreMode` and navigated to Explore's series
  // builder — a surface that no longer renders, whose saved-view store has no
  // writer left, and whose capability is superseded by SQLite investigations
  // (migration 047), per docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.3. The
  // entry kind is gone from core/nav-index.js too, so nothing reaches here:
  // an executor for an entry the index cannot produce is dead weight, and
  // keeping it would be a door standing open onto a deleted room.
  // UNIT 9: shell-affordance commands (core/nav-index.js's COMMAND_ENTRIES).
  // Both flip a shell-level state flag the normal repaint already reads —
  // exactly the same mechanism their own click affordances use (the topbar
  // Journal button / the Export rail's "Present" button), never a second,
  // parallel path.
  if (entry.kind === 'command') {
    // A command that names a DESTINATION navigates through the same
    // navigateTo() a route entry uses — the palette is a front-door to the
    // existing grammar, never a second navigation mechanism. This branch
    // exists because a route with no NAV_ITEMS seat cannot be a route entry
    // (buildRouteEntries derives those from NAV_ITEMS), and Explore Report is
    // exactly that: registered, reachable, deliberately unseated (it is a
    // segment inside Explore, not a sixth island).
    //
    // A command entry MAY also carry a `seg` — the target screen's own
    // sub-navigation field to seed (today: Explore's `exploreSeg`) — seeded
    // on ctx BEFORE navigateTo() so it is already in place the moment the
    // destination's own render reads it, mirroring the seed order the
    // section doorway itself uses (settings/sections/data.js's
    // `sn-open-export`). This is a data field on the entry, not a hardcoded
    // per-id branch, so any future command entry that needs to land on a
    // sub-surface reuses the same mechanism.
    if (entry.route) {
      if (entry.seg) ctx.exploreSeg = entry.seg;
      // 2026-09-27 optimize-16 sidebar (second pass): cmd-pitching-open is a
      // command entry (Pitching has no NAV_ITEMS/sidebar seat any more) that
      // still needs Music's own section seeded — the same field the route
      // branch above seeds for a sidebar-mirrored Music row.
      if (entry.section && entry.route === 'music') { ctx.musicSection = entry.section; ctx.musicSectionSeed = true; }
      await navigateTo(ctx, entry.route, {
        rerenderWithLoad: () => (typeof ctx._rerenderWithLoad === 'function' ? ctx._rerenderWithLoad() : undefined),
      });
      return { kind: 'handled' };
    }
    if (entry.id === 'cmd-journal-open') {
      // Open, not toggle: someone who typed "Open journal" wants it open.
      // The panel is a shell zone, so it survives the navigation that a
      // route entry would have caused — nothing else to clear or restore.
      ctx.journalOpen = true;
      return { kind: 'render' };
    }
    // AUDIT F-41 · the Meeting Mode branch is REMOVED along with its entry in
    // core/nav-index.js's COMMAND_ENTRIES. Meeting Mode presents a
    // report and this build has no report source, so the command opened a
    // full-viewport layer onto nothing. Removing the entry alone would have
    // left an executor branch nothing can reach; removing the branch alone
    // would have left the entry indexed and inert. Both halves go together.
    //
    // The layer is dormant, not deleted — `screens/meeting/**` and its own
    // enter action still set `state.meetingMode`, and Escape still leaves it.
    return { kind: 'render' };
  }
  if (entry.kind === 'verb') {
    // Verb entries teach, they don't blindly execute without a live target
    // (spec: INSPECT/DRILL/SCOPE all need a focused/hovered datum the
    // palette itself has no way to know). COMPARE is the one verb that CAN
    // execute unconditionally (open the tray) since it doesn't need a datum.
    if (entry.id === 'verb-compare') {
      if (Array.isArray(ctx.comparePins) && ctx.comparePins.length) {
        ctx.compareOpen = true;
      }
      return { kind: 'render' };
    }
    // Every other verb: open the `?` cheat-sheet so the user sees the real
    // keyboard trigger instead of the palette silently doing nothing.
    ctx.shortcutSheetOpen = true;
    return { kind: 'render' };
  }
  return { kind: 'render' };
}

// ── HTML ─────────────────────────────────────────────────────────────────
function _entryIcon(entry) {
  if (entry.kind === 'route') return entry.iconName || 'grid';
  if (entry.kind === 'release') return 'disc';
  if (entry.kind === 'post') return 'film';
  if (entry.kind === 'savedView') return 'trending-up';
  if (entry.kind === 'command') return entry.iconName || 'zap';
  if (entry.kind === 'question') return 'sparkles';
  if (entry.kind === 'pin') return 'pin';
  if (entry.kind === 'note') return entry.noteKind === 'task' ? 'check' : 'file';
  if (entry.kind === 'curator') return 'users';
  if (entry.kind === 'action' || entry.kind === 'journal' || entry.kind === 'artist') return entry.iconName || 'zap';
  return 'zap'; // verb
}

/**
 * U6.7 · A ROW'S STABLE IDENTITY, across a filter re-render.
 *
 * The listbox is rebuilt on every keystroke, so neither node identity nor the
 * row's index is an identity at all: row #0 after typing a letter is usually a
 * different command than row #0 before it. The liquid indicator needs to know
 * whether the highlight MOVED (travel) or the list simply became a different
 * list (snap), and that question is only answerable against a key that names
 * the entry itself. Every entry kind already carries one — a route, a release
 * id, a saved-view id, a command/verb id — with the label as the last resort.
 */
function _entryKey(entry) {
  const kind = entry.kind || 'entry';
  const id = entry.id || entry.route || entry.releaseId || entry.savedViewId || entry.label || '';
  return `${kind}:${id}`;
}

function _entryRow(entry, isActive, idx, isTop = false) {
  const cls = `pal-item${isActive ? ' pal-active' : ''}${isTop ? ' pal-item--top' : ''}`;
  const sub = entry.sublabel ? `<span class="pal-item-sub muted sm">${escapeHtml(entry.sublabel)}</span>` : '';
  const keys = entry.keys ? `<span class="pal-item-keys muted sm">${escapeHtml(entry.keys)}</span>` : '';
  return `<button type="button" class="${cls}" role="option" id="pal-opt-${idx}"
      aria-selected="${isActive ? 'true' : 'false'}"
      data-action="palette-execute" data-index="${idx}"
      data-pal-key="${escapeHtml(_entryKey(entry))}">
    <span class="pal-item-icon" aria-hidden="true">${icon(_entryIcon(entry), { size: 14 })}</span>
    <span class="pal-item-body">
      <span class="pal-item-label">${escapeHtml(entry.label)}</span>
      ${sub}
    </span>
    ${keys}
  </button>`;
}

// ── U-LC1 · satellites, ghost completion, filter tabs ───────────────────────

// SEND-BACK DEFECT 12 · THE SATELLITES ARE GLASS, AND THAT IS WHY THEY SIT
// OUTSIDE THE PILL.
//
// The handoff asks for "four GLASS scope buttons (data-glass, ride the
// transient plane)". They shipped as flat `--bg-2` circles INSIDE the dialog,
// and inside is exactly where they could never be glass: 96-glass.css's
// `.lg .lg:not(.lg--specimen) .lg__lens { backdrop-filter: none !important }`
// is a stated CORRECTNESS law ("no glass on glass — what is behind a nested
// lens is its parent's own near-solid plate"), and tests/u59-transient-family
// U5.9-5 pins that no descendant of `.pal-dialog` carries `.lg` at all. A
// `data-glass` satellite inside the pill would have burned four SVG filters to
// render nothing.
//
// APPLE-MOTION-SPEC §1.2 puts them outside anyway — "four circular glass
// satellite buttons sit to the pill's RIGHT… they ride with the pill" — so the
// spec-faithful placement and the material law want the same thing. They are
// now siblings of `.pal-dialog` inside `.pal-cluster`, over the scrim, where a
// backdrop-filter has real image data to refract.
//
// They are emitted BEFORE the dialog in the string (CSS `order` puts them to
// its right) for two reasons: it keeps them ahead of the dialog in tab order,
// and U5.9-5's scan reads "inside the palette" as "everything after the
// `.pal-dialog` opening tag", so anything emitted after it would read as a
// nested `.lg` to that pin even though the DOM disagrees.
//
// RECORDED DEVIATION (D-ULC1-1): the tier is `.lg--overlay`, not `.lg--sheet`.
// `.lg--sheet` is glass.js's transient-plane MARKER, so taking it would charge
// four 34px circles against the transient cap that exists to hold ONE summoned
// surface — the split's whole premise (glass.js's CAP_TRANSIENT_AREA note) is
// "the transient figure is one surface's area". `.lg--overlay` gives them the
// pill's own six-layer recipe — the same lens, the same floor-clamped plate,
// the same rim — so they read as chips cut from the pill's material rather
// than as a second, different glass; the first pass used the BARE rung (no
// plate) and, over the scrim, the tint and gloss with nothing behind them
// rendered as near-black blobs with unreadable glyphs (screenshot
// frames/V-open-calm.png, first iteration). Four of them measure ~4600px²,
// about 0.35% of a 1440×900 viewport against the chrome plane's 25% cap —
// reported by glassBudget() like every other surface, nowhere near it.

// Hover-preview strip (Apple's "placeholder instantly previews the scope name
// + a ⌘N hint chip, no layout shift — text swap only", §1.2). CSS-only
// (`:has()`, `.pal-dialog:has(.pal-sat[data-scope="X"]:hover) …`, in
// 10-command-palette.css): this component never re-renders on hover, so a
// per-satellite preview item is emitted once and toggled purely by the
// stylesheet — the same "state a stylesheet owns, not a re-render" posture
// `.pal-item:hover` already uses two rules up.

// SEND-BACK DEFECT 9 · HOVER PREVIEWS THE SCOPE NAME IN THE PLACEHOLDER.
//
// §1.2 is specific about WHERE the preview lands: "the pill PLACEHOLDER
// instantly (≤50ms) previews the scope name… and a ⌘N hint chip appears at the
// field's RIGHT EDGE. No layout shift — text swap only." Only the right-edge
// chip was implemented; the placeholder never changed, so hovering a satellite
// told the user which key to press but not what the field would BECOME.
//
// A placeholder cannot be swapped from CSS, and this component deliberately
// does not re-render on hover (that would be a repaint per pointer move). So
// the preview is an overlay pinned to the field's text origin, one item per
// scope, all four emitted once and toggled purely by the stylesheet — the same
// "state a stylesheet owns, not a re-render" posture the ⌘N chips above use.
// It is shown only while the real placeholder is visible
// (`:has(.pal-search-input:placeholder-shown)`), so it can never cover text the
// user actually typed, and the real placeholder goes transparent underneath it
// rather than moving anything.

// Inline ghost completion (§1.3 — "the field answers first").
//
// SEND-BACK DEFECT 7 · A WHOLE-LABEL PREFIX TEST IS DEAD ON THIS INDEX. Every
// route entry core/nav-index.js builds is labelled with a verb prefix ("Go to
// Music", "Open journal"), so a strict `label.startsWith(query)` ghosted
// literally nothing a user would ever type — "mus" produced no ghost at all,
// and the one feature §1.3 calls "the surface responds where the eye already
// is" never appeared.
//
// The fix is still a PREFIX match, not a fuzzy one — it just admits every WORD
// BOUNDARY in the label as a candidate start, which is what Apple's own
// completion does ("kit" → *Keynote*, not a mid-word splice). So "mus" ghosts
// "Music" out of "Go to Music"; "jour" ghosts "journal" out of "Open journal";
// and a match that begins mid-word still ghosts nothing, because completing
// into the middle of a token would put characters on screen the user has no
// way to have meant.
function _ghostToken(query, label) {
  const q = query.toLowerCase();
  const lower = label.toLowerCase();
  for (let i = 0; i < label.length; i += 1) {
    // A word boundary: index 0, or the first character after a space/dash/slash.
    if (i > 0 && !/[\s\-/·]/.test(label[i - 1])) continue;
    if (lower.startsWith(q, i)) {
      const rest = label.slice(i + query.length);
      // The completion must stop at the end of the TOKEN it completed — a
      // ghost that ran on into the next word would be promising a phrase.
      const cut = rest.search(/[\s\-/·]/);
      return cut === -1 ? rest : rest.slice(0, cut);
    }
  }
  return '';
}

// The invisible `.pal-ghost-q` spacer is what lets the dimmed remainder land
// exactly after the caret without a second measured layout.
function _ghostHtml(query, topEntry) {
  if (!query || !topEntry) return '';
  const label = String(topEntry.label || '');
  const rest = _ghostToken(query, label);
  if (!rest) return '';
  return `<span class="pal-ghost" aria-hidden="true"><span class="pal-ghost-q">${escapeHtml(query)}</span><span class="pal-ghost-rest">${escapeHtml(rest)}</span><span class="pal-ghost-ic">${icon(_entryIcon(topEntry), { size: 12 })}</span></span>`;
}

// Filter-tab row (§1.3 — "a finer scope surface… once results exist"). Built
// from the SAME unscoped result set the satellites narrow, so a tab can never
// claim a count the list doesn't actually contain; clicking one sets
// ctx.palette.scope through the identical 'palette-scope' action the
// satellites use — one control surface, two entry points.

/**
 * commandPaletteHtml(ctx) → HTML string ('' when closed).
 *
 * A proper combobox/listbox pattern (spec §2 V5, wave item — a11y is a
 * non-negotiable of this unit): the wrapping dialog owns
 * role="dialog"+aria-modal, the input is role="combobox" with
 * aria-expanded/aria-controls/aria-activedescendant pointing at the
 * highlighted role="option" row — same ARIA shape dropdown.js's own trigger
 * button uses, applied to a live-filtered list instead of a static one.
 */
export function commandPaletteHtml(ctx) {
  const pal = ctx && ctx.palette;
  if (!pal || !pal.open) return '';
  // U-LC1 · the dismiss phase. The rows the two-phase Escape is clearing stay
  // RENDERED (and invisible — the evaporate keyframe holds them at opacity 0)
  // for BOTH phases, because a container can only retract from a height it
  // actually has; `escapePalette` clears the query only once the retraction has
  // finished. What the phase governs here is everything the user should no
  // longer be reading: the field's own text, the ghost completion, the filter
  // tabs and the verb hints.
  const dismissPhase = pal.dismissPhase || null;
  const showRows = true;
  // 2026-09-27 optimize-16 cmdk: one Spotlight-style list (see paletteView).
  const view = paletteView(ctx);
  const results = view.flat;
  const scopeDef = _scopeDef(pal.scope);
  // A297 — THE PLACEHOLDER MAY ONLY PROMISE WHAT THE INDEX ACTUALLY HOLDS.
  //
  // It read "Go to a screen, a release, a verb…" unconditionally, while
  // buildNavIndex()'s release entries come from `ctx.discography`, which is
  // populated by Music's own route loader and is therefore NULL until the user
  // has visited Music this session. Typing a real release title from any other
  // screen rendered "No matches" under a placeholder promising that exact
  // search — the surface telling the owner their catalog is not there.
  //
  // No new fetch and no new channel (the module's own G6 rule, and the
  // campaign's NO-NEW-IPC rule): the index still holds only what is already in
  // memory. What changes is that the COPY now reports that state honestly, in
  // both directions, and the empty state names the reason instead of implying
  // the catalog is missing.
  const releaseCount = _paletteReleaseCount(ctx);
  // H-2 fix (cold-audit finding) — posts join releases under the exact same
  // A297 honesty rule: state.contentUniverse is null until the reader has
  // visited Content this session, and the placeholder/empty-note may only
  // promise a search the index actually holds right now.
  const postCount = _palettePostCount(ctx);
  // Byte-identical to the pre-H-2 string in the two cases A297 already
  // covered (no release loaded / a release loaded, no posts): "a release"
  // slots in exactly where it always did, "a post" is additive after it.
  const searchableNouns = [releaseCount ? 'a release, ' : '', postCount ? 'a post, ' : ''].join('');
  void searchableNouns;
  const artistName = _artistNameOf(ctx || {});
  const placeholder = artistName ? `Ask about ${artistName}, or find something…` : 'Ask, or find something…';
  const leadIcon = scopeDef ? scopeDef.iconName : 'search';
  const activeIndex = Math.max(0, Math.min(pal.activeIndex || 0, results.length - 1));
  const unloaded = [
    !releaseCount ? { noun: 'Releases', screen: 'Music' } : null,
    !postCount ? { noun: 'Posts', screen: 'Content' } : null,
  ].filter(Boolean);
  const emptyNote = (unloaded.length && pal.query)
    ? `<div class="pal-empty-note muted sm">`
      + unloaded.map((u) => `${escapeHtml(u.noun)} are searchable once ${escapeHtml(u.screen)} has loaded this session.`).join(' ')
      + `</div>`
    : '';
  // Scope honesty: Artists/Platforms carry no nav-index kind at all (see
  // PALETTE_SCOPES above), so they are ALWAYS empty regardless of query — the
  // message says so plainly instead of reading as "no matches for your text",
  // which would imply a different query might have worked.
  const scopeEmptyNote = scopeDef && !scopeDef.kinds.length
    ? `<div class="pal-empty muted sm">${escapeHtml(scopeDef.label)} aren’t indexed in the palette yet.</div>`
    : '';
  let gi = 0;
  const noneHead = view.none
    ? `<div class="pal-none" data-pal-key="h:none" role="presentation"><span class="pal-none-t">No good match for “${escapeHtml(pal.query || '')}”.</span> <span class="pal-none-s">Try one of these:</span></div>`
    : '';
  const sectionHtml = view.sections.map((sec) => {
    const head = (sec.id === 'try' || sec.id === 'browse') ? '' : `<div class="pal-group-h" data-pal-key="h:${escapeHtml(sec.id)}" role="presentation">${escapeHtml(sec.label)}</div>`;
    const body = sec.items.map((e) => { const i = gi; gi += 1; return _entryRow(e, i === activeIndex, i, sec.id === 'top'); }).join('');
    return head + body;
  }).join('');
  const emptyHelp = (!pal.query && !view.sections.filter((x) => x.id !== 'browse').length)
    ? `<div class="pal-empty muted sm" data-pal-key="h:empty">${ctx && ctx.activeArtistId ? 'Type a question, a release or a post.' : 'Pick an artist (⌘⇧A) to ask about their numbers.'}${emptyNote}</div>`
    : '';
  const rows = !showRows ? '' : (noneHead + sectionHtml + emptyHelp);
  // R1.8.3 ARIA: a role="listbox" must own at least one option (axe
  // aria-required-children). With zero option rows (empty state, no-match
  // note, hidden rows) the same container is a labelled group instead; the
  // id and the .pal-listbox class are unchanged so aria-controls and the
  // app.js row queries keep working.
  const listboxRole = (showRows && gi > 0) ? 'listbox' : 'group';
  const hintBody = '';
  const hint = `<div class="pal-hint muted sm">${hintBody}</div>`;
  // Nothing is being navigated while the surface is clearing itself, so the
  // combobox announces no active row for the duration.
  const activeId = (!dismissPhase && results.length) ? `pal-opt-${activeIndex}` : '';
  const topEntry = (showRows && results.length) ? results[0] : null;
  const ghostHtml = dismissPhase ? '' : _ghostHtml(pal.query, topEntry);
  // RE-FILM · the tab row is CONTENT, so it leaves with the content, not ahead
  // of it. Dropping it at the evaporate edge collapsed 40px in a single
  // un-animated frame right at the head of the retraction (filmed: 89 → 49) —
  // a pop where the spec asks for "content evaporates, THEN the vessel moves".
  // It now evaporates alongside the rows and retracts inside the same box.
  const filterTabsBody = '';
  const growClass = pal.justGrew && !dismissPhase ? ' pal-results-grow--in' : '';
  const retractClass = dismissPhase === 'retracting' ? ' pal-results-grow--retracting' : '';
  // Held for BOTH phases: the keyframe's `both` fill keeps the rows at opacity
  // 0 through the retraction, so the vessel is genuinely empty to the eye while
  // it still has the height it is collapsing from.
  const evapClass = dismissPhase ? ' pal-grow-inner--evaporating' : '';
  // U5.9 (audit F-43) · ONE SOURCE-ANCHORED COMMAND MATERIAL. The palette and
  // the `?` sheet were the flat Tier-2 transient recipe; they are now the real
  // register — `lg lg--overlay lg--sheet` WITH `data-glass` (glass.js scans
  // `.lg[data-glass]`; the class alone mounts nothing — live bug B-2). The
  // material moved OUT of 96-glass.css's Tier-2 groups in the same change, so
  // there is exactly one backdrop-filter on this surface, not two.
  //
  // `.lg__content` wraps the entire dialog body because the engine mounts its
  // six layers as this element's first children: the search row, the results
  // listbox and the footer are the OPAQUE INNER PLATE's content, and anything
  // left outside the wrapper would be painted over by tint/gloss/rim. The
  // dialog's own ARIA, `data-modal-stop`, the input id, the combobox/listbox
  // wiring and every data-action are unchanged — this is an optical change.
  //
  // U-LC1 RESCUE · THE SKELETON IS INVARIANT WHILE THE PALETTE IS OPEN.
  // `.pal-cluster` (satellites + dialog), `.pal-search-row`, `.pal-hint`,
  // `.pal-results-grow` (filter tabs + listbox) and `.pal-foot` are ALWAYS
  // emitted; only their contents and their class lists vary. That is what lets
  // components/palette-mount.js keep the live dialog — and its mounted glass,
  // and its focused `<input>` — alive across a keystroke instead of rebuilding
  // the surface (and a fresh SVG displacement filter) every time.
  return `<div class="pal-overlay" data-action="palette-close">
    <div class="pal-cluster" data-modal-stop role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="pal-dialog lg lg--overlay lg--sheet" data-glass data-modal-stop>
      <div class="lg__content">
      <div class="pal-search-row">
        <span class="pal-search-icon" aria-hidden="true">${icon(leadIcon, { size: 15 })}</span>
        <div class="pal-input-wrap">
          <input
            id="${PALETTE_INPUT_ID}"
            class="pal-search-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-listbox"
            aria-activedescendant="${escapeHtml(activeId)}"
            aria-autocomplete="list"
            aria-label="Ask a question or find something"
            autocomplete="off"
            placeholder="${escapeHtml(placeholder)}"
            value="${escapeHtml(dismissPhase ? '' : (pal.query || ''))}"
            data-action="palette-search"
          />
          ${ghostHtml}
        </div>
        <span class="kbd pal-esc-hint">Esc</span>
      </div>
      ${hint}
      <div class="pal-results-grow${growClass}${retractClass}">
        <div class="pal-grow-inner${evapClass}">
        <div class="pal-filter-tabs" role="group" aria-label="Narrow results">${filterTabsBody}</div>
        <div class="pal-listbox" id="pal-listbox" role="${listboxRole}" aria-label="Results">
          <span class="pal-liquid" aria-hidden="true"></span>
          ${rows}
        </div>
        </div>
      </div>
      <div class="pal-foot muted sm">
        <span><span class="kbd">↑</span><span class="kbd">↓</span> move</span>
        <span><span class="kbd">Return</span> open</span>
        <span><span class="kbd">⌘</span><span class="kbd">Return</span> full page</span>
      </div>
      </div>
      </div>
    </div>
  </div>`;
}

// ── `?` keyboard cheat-sheet (spec §4.3 — "always one key away") ───────────
const KEYBOARD_MAP = [
  { keys: '⌘/Ctrl+K', verb: 'NAVIGATE', action: 'open the command palette' },
  { keys: '?', verb: 'NAVIGATE', action: 'show this cheat-sheet' },
  // U16 (2026-09-24 optimize-16): the sidebar's own top-level order.
  // 2026-09-27 optimize-16 sidebar (second pass): Roster and Ask stay off the
  // sidebar (⌘K / Today's "All artists" link instead); Music relabels to
  // Releases; Pitching folds back into Releases and loses its own row too
  // (its own ⌘K door, cmd-pitching-open), so the tree is five rows again.
  // 1.7 U0 added Calendar as the sixth row (layout/shell.js SIDEBAR_TREE);
  // 1.9 Task 13 brings this line up to it.
  { keys: '⌘/Ctrl+1…6', verb: 'NAVIGATE', action: 'go to: Today, Audience, Releases, Content, Reports, Calendar' },
  { keys: '⌃⌘S or ⌘\\', verb: 'NAVIGATE', action: 'collapse the sidebar to icons, or show its labels' },
  // 1.9 F10 (Task 21): list keys inside a list that carries data-list-keys
  // (core/list-keys.js); I on a focused source mark (components/popover.js).
  { keys: 'J K', verb: 'NAVIGATE', action: 'next and previous row in a list' },
  { keys: 'Enter', verb: 'NAVIGATE', action: 'open the focused row' },
  { keys: 'Space', verb: 'INSPECT', action: 'peek at the focused row' },
  // Each of the two I rows names its context first, so they read as two places.
  { keys: 'I', verb: 'INSPECT', action: 'on a source mark: where a number comes from' },
  { keys: 'i / Enter', verb: 'INSPECT', action: 'on a chart datum: pin the Lens' },
  { keys: '→ ]', verb: 'DRILL', action: 'descend into the focused aggregate' },
  { keys: '← [ Backspace', verb: 'DRILL', action: 'ascend one breadcrumb' },
  { keys: 'c / Shift+C', verb: 'COMPARE', action: 'pin the focused entity / open the tray' },
  { keys: 'g', verb: 'SCOPE', action: 'focus the jump-to-date input' },
  { keys: 'Shift+[ Shift+]', verb: 'SCOPE', action: 'step the global scope' },
  { keys: 'Esc', verb: '(all)', action: 'close the topmost overlay' },
  // 1.9 F6: one undo stack (core/undo-stack.js), on any screen.
  { keys: '⌘/Ctrl+Z', verb: '(all)', action: 'undo the last change' },
];

export function shortcutSheetHtml(ctx) {
  if (!ctx || !ctx.shortcutSheetOpen) return '';
  const rows = KEYBOARD_MAP.map((r) => `<tr>
    <td class="sheet-keys">${r.keys.split(' ').map((k) => `<span class="kbd">${escapeHtml(k)}</span>`).join(' ')}</td>
    <td class="sheet-verb muted sm">${escapeHtml(r.verb)}</td>
    <td>${escapeHtml(r.action)}</td>
  </tr>`).join('');
  // U3.4 (audit F-43 / F-39). Two things landed here:
  //   * The sheet CLAIMED role="dialog" aria-modal="true" with zero focus
  //     management. It now carries the behaviour behind the claim — the
  //     heading takes tabindex="-1" so core/overlay-modality.js can move
  //     focus into the sheet on open, trap Tab inside it, and return focus to
  //     whatever opened it on close. (Escape stays with app.js's precedence
  //     chain — one owner for the whole ordering.)
  //   * The table had NO scroll container inside an `overflow: hidden` dialog,
  //     so at 400% zoom / short viewports the last rows were unreachable.
  //     `.sheet-scroll` is that container; the geometry lives in
  //     10-command-palette.css.
  //   * U5.9 (audit F-43): the sheet is the palette's twin, so it takes the
  //     identical material — `lg lg--overlay lg--sheet` + `data-glass` — and
  //     the same `.lg__content` wrapper, with the head and the scroller (the
  //     OPAQUE TABLE PLATE's content) inside it. U3.4's reflow survives
  //     verbatim: `.sheet-scroll` is still the single internal scroller, still
  //     the flex child that shrinks, and the wrap/inline-size rules in
  //     10-command-palette.css are untouched — the flex column simply moved
  //     from the dialog box onto its content layer (96-glass.css).
  return `<div class="pal-overlay" data-action="shortcut-sheet-close">
    <div class="pal-dialog sheet-dialog lg lg--overlay lg--sheet" data-glass data-modal-stop role="dialog" aria-modal="true" aria-labelledby="sheet-title">
      <div class="lg__content">
        <div class="sheet-head">
          <h2 id="sheet-title" tabindex="-1">Keyboard shortcuts</h2>
          <button class="icon-btn" data-action="shortcut-sheet-close" aria-label="Close">${icon('close', { size: 16 })}</button>
        </div>
        <div class="sheet-scroll" data-scroll-preserve="shortcut-sheet">
          <table class="sheet-table"><tbody>${rows}</tbody></table>
        </div>
      </div>
    </div>
  </div>`;
}

// ── Coach-mark ghost hint (spec §4.2) ───────────────────────────────────────
// A tiny, dismissible one-liner a screen can render next to an inspectable
// glyph / drill door the FIRST time the user encounters that affordance kind
// this browser profile. `id` is a stable coach-mark id ('inspect'|'drill'|
// 'compare'|'brush'); the caller decides WHERE to render it (typically right
// beside the first live instance of that affordance on the current screen) —
// this module only owns whether it's still due to show + the render/dismiss.
export function coachMarkHtml(ctx, id, text) {
  if (!id || !text) return '';
  const seen = ctx && ctx.coachMarksSeen instanceof Set ? ctx.coachMarksSeen : null;
  if (seen && seen.has(id)) return '';
  return `<span class="coach-mark" data-action="coach-dismiss" data-coach-id="${escapeHtml(id)}" role="button" tabindex="0">
    ${escapeHtml(text)}
  </span>`;
}

// ── Registered actions ──────────────────────────────────────────────────────

// 'pin-this' (w1e unit 1.5): pins what the screen is showing — the open
// release, the open post, or the screen itself — to Today, on this Mac. A
// pin is a reference, never a figure; Today's Pinned strip (unit 2.1b) reads
// the numbers fresh. 10-second Undo.
export async function pinThis(ctx) {
  const target = pinTargetFrom(ctx);
  if (!target) {
    showToast('info', ctx && ctx.activeArtistId ? 'Open a release, a post or a screen to pin it to Today.' : 'Pick an artist first, then pin.');
    return null;
  }
  const res = addPin(target);
  if (!res) { showToast('error', 'Couldn’t pin that on this Mac.'); return null; }
  if (!res.created) { showToast('info', `“${res.pin.label}” is already pinned to Today.`); return res; }
  showToast('success', `Pinned “${res.pin.label}” to Today · ${whereThisLivesWords('pin')}.`, {
    duration: 10000,
    action: { label: 'Undo', onClick: () => { removePin(res.pin.id); } },
  });
  return res;
}

registerActions({
  'pin-this': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    await pinThis(ctx);
  },
});

registerActions({
  'palette-search': (target, ctx, eventType) => {
    if (eventType !== 'input' && eventType !== 'change') return;
    if (!ctx.palette) return;
    // U-LC1 · `justGrew` fires the downward-growth keyframe for exactly the
    // one keystroke where the (scoped) result set goes from empty to
    // non-empty — computed here, in the mutation layer, rather than in the
    // view, because deciding "was it empty a moment ago" needs the PRIOR
    // state and views stay pure/side-effect-free in this codebase. It
    // self-clears on the very next keystroke once results are already
    // showing (prevHadResults becomes true), so a growth pulse never repeats
    // while a result set stays populated across further typing.
    //
    // SEND-BACK DEFECT 6 · `!prevHadResults && nowHasResults` was unreachable
    // on the ordinary typing path. An EMPTY query already lists all eleven
    // entries, so `prevHadResults` is true from the first keystroke onward and
    // the growth keyframe never fired at all — it only existed for a
    // no-results→results recovery. The edge that matters is the CONTAINER
    // GETTING TALLER: from nothing (the honest "grows out of the pill" case)
    // or by enough rows that the eye reads it as an expansion. A one-row
    // increase is not that, and pulsing the whole list for it would be busier
    // than the pop it replaced — hence the threshold rather than `next >
    // prev`.
    //
    // RE-FILM · THE `+N ROWS` CLAUSE IS GONE, and that is the fix for the
    // mid-typing flash. `justGrew` drives a `0fr → 1fr` keyframe, which is
    // honest for exactly ONE transition — a container that really is empty
    // growing out of the pill. Applying it to a list that merely got taller
    // collapsed the box to zero for a frame first (filmed: 155 → 0 → … → 270),
    // which is the same flash the owner reported at the top of this unit. A
    // non-empty resize is animated from its ACTUAL current height by
    // components/palette-mount.js's `_animateResize`, which the keyed subtree
    // finally makes measurable.
    const prevCount = paletteScopedResults(ctx).length;
    ctx.palette = { ...ctx.palette, query: target.value || '', activeIndex: 0 };
    const nextCount = paletteScopedResults(ctx).length;
    const grew = prevCount === 0 && nextCount > 0;
    ctx.palette = { ...ctx.palette, justGrew: grew };
    _paint(ctx);
  },
  // U-LC1 · satellite / filter-tab click. Clicking the ALREADY-active scope
  // clears it back to unscoped (a toggle, matching every other "clicking the
  // active pill turns it off" affordance in this app) — Apple's own satellite
  // has no such un-scope gesture (Spotlight's scopes are additive filters,
  // not exclusive modes), but ours are mutually exclusive single-select, so a
  // way back to "everything" is a real requirement, not a divergence.
  'palette-scope': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    if (!ctx.palette) return;
    const scope = target && target.dataset && target.dataset.scope;
    if (!scope) return;
    const next = ctx.palette.scope === scope ? null : scope;
    ctx.palette = { ...ctx.palette, scope: next, activeIndex: 0, justGrew: false };
    _paint(ctx);
  },
  'palette-execute': async (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const idx = Number(target && target.dataset && target.dataset.index);
    // The SAME scoped list the view just rendered `data-index` against —
    // using the unscoped paletteResults() here would execute a different
    // entry than the one the user actually clicked whenever a scope is active.
    const results = paletteScopedResults(ctx);
    const entry = Number.isInteger(idx) ? results[idx] : null;
    if (!entry) return;
    // 'route'/'release'/'savedView' outcomes ('handled') already triggered
    // their own navigateTo/drillTo render pump internally; only the 'verb'
    // branches ('render' — a plain ctx mutation with no navigation) need an
    // explicit repaint here, mirroring lens.js/compare-tray.js's own
    // registered-action tail (`if (typeof ctx._render === 'function')
    // ctx._render()`).
    const outcome = await _executeEntry(ctx, entry);
    if (outcome && outcome.kind === 'render' && typeof ctx._render === 'function') {
      ctx._render();
    }
  },
  'palette-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    closePalette(ctx);
    if (typeof ctx._render === 'function') ctx._render();
  },
  'shortcut-sheet-close': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    ctx.shortcutSheetOpen = false;
    if (typeof ctx._render === 'function') ctx._render();
  },
  'coach-dismiss': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const id = target && target.dataset && target.dataset.coachId;
    if (!id) return;
    markCoachSeen(id);
    ctx.coachMarksSeen = loadSeenCoachMarks();
    if (typeof ctx._render === 'function') ctx._render();
  },
});
