// components/time-scope.js — W-INT-3 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 4 SCOPE, §7 W-INT-3). The shared LOCAL time-window vocabulary.
//
// WHY THIS FILE EXISTS: before this unit, Timeline owned the app's only rich
// time-nav machinery (zoom presets + paging + jump-to-date + a buffer-of-1
// refetch-avoidance decision) entirely inside adapters/timeline-adapter.js,
// and Explore had its own, separate, poorer vocabulary (range PILLS only —
// screens/explore/handlers.js's RANGES Set / 'explore-set-range', no zoom
// paging, no jump-to-date). INTERACTION-SPEC §7 W-INT-3 calls this "the
// two-vocabulary gap" and requires promoting Timeline's richer nav into a
// shared component WITHOUT rewriting its semantics. (Timeline's own
// windowForZoom/pageWindow/jumpToDate/needsRefetch/bufferRangeFor test suite,
// tests/timeline-screen.test.js, is gone with the screen — RUL-07, then S9
// U7's fossil sweep of the adapters/timeline-adapter.js shim it exercised.)
//
// THE PROMOTION: this module is the single source of truth for the pure
// window/zoom/paging math. adapters/timeline-adapter.js used to re-export
// every one of these functions verbatim as a Timeline back-compat shim;
// Timeline itself was killed at RUL-07 (screens/timeline/** deleted) and the
// shim was deleted at S9 U7 (fossil sweep) once it was confirmed to have
// zero real importers left (only stale comments claimed otherwise). Explore
// (screens/explore/handlers.js) is this module's one real consumer now,
// importing directly.
//
// SCOPE OF THIS FILE: only the LOCAL-window vocabulary (Tier 1 in the spec —
// "promote Timeline's richer nav into a shared component, Explore adopts
// it"). The GLOBAL scope control (Tier 2 — an optional top-bar range that
// propagates to every screen's default window) lives in core/scope-state.js,
// which is built on top of this module's same {startMs,endMs} shape.
//
// Renderer law: pure functions only (no DOM, no IPC, no fetch) — this module
// is unit-testable without Electron, exactly like core/scroll-keeper.js /
// core/drill-stack.js before it. `zoomControl()`/`pagingControl()` at the
// bottom are the one HTML-string exception (thin wrappers over
// components/controls.js's segmented() + a couple of buttons), kept here so
// BOTH Timeline and Explore's view.js files render the identical markup/
// data-action contract instead of each hand-rolling their own.
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { segmented } from './controls.js';
import { dayKey } from '../lib/passport-format.js';

// ── D2 (Timeline's original naming): discrete zoom presets ──────────────────
export const ZOOM_SPANS = { '2W': 14, M: 30, Q: 91, Y: 365 };
export const ZOOM_OPTIONS = ['2W', 'M', 'Q', 'Y'];

export function isValidZoom(z) {
  return Object.prototype.hasOwnProperty.call(ZOOM_SPANS, z);
}

function _dayMs(iso) {
  const s = typeof iso === 'string' ? iso : null;
  if (!s) return NaN;
  const t = new Date(s.length <= 10 ? `${s}T00:00:00Z` : s).getTime();
  return t;
}

function _isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// windowForZoom(zoom, { anchorMs, nowMs }) → { startMs, endMs } | null
//
// The window ENDS at anchorMs (default "today", UTC midnight) and spans
// ZOOM_SPANS[zoom] days back from there. Future-clamped: anchorMs is capped to
// nowMs so paging/jump can never produce a window ending after today (mirrors
// calendar's atCap — "no future analytics to show").
export function windowForZoom(zoom, { anchorMs = null, nowMs = Date.now() } = {}) {
  if (!isValidZoom(zoom)) return null;
  const spanDays = ZOOM_SPANS[zoom];
  const todayMs = Date.parse(_isoDay(nowMs) + 'T00:00:00Z');
  let endMs = anchorMs != null && Number.isFinite(anchorMs) ? anchorMs : todayMs;
  if (endMs > todayMs) endMs = todayMs; // future-clamp
  const startMs = endMs - (spanDays - 1) * 86400000;
  return { startMs, endMs };
}

// Shift the window by one full span in either direction (paging), future-
// clamped so "next" can never page past today. Returns a NEW {startMs,endMs};
// pure, does not mutate.
export function pageWindow(win, zoom, direction, { nowMs = Date.now() } = {}) {
  if (!win || !isValidZoom(zoom)) return win;
  const spanDays = ZOOM_SPANS[zoom];
  const shiftMs = spanDays * 86400000 * (direction < 0 ? -1 : 1);
  const todayMs = Date.parse(_isoDay(nowMs) + 'T00:00:00Z');
  let endMs = win.endMs + shiftMs;
  if (endMs > todayMs) endMs = todayMs;
  const startMs = endMs - (spanDays - 1) * 86400000;
  return { startMs, endMs };
}

// Snap an arbitrary jump-to date into a window ending on that date (clamped to
// today), for the <input type=date> control. Invalid/empty date → null (caller
// keeps the current window).
export function jumpToDate(dateStr, zoom, { nowMs = Date.now() } = {}) {
  const ms = _dayMs(dateStr);
  if (!Number.isFinite(ms)) return null;
  return windowForZoom(zoom, { anchorMs: ms, nowMs });
}

// D1: does panning FROM `bufferRange` TO `nextWindow` require a real refetch,
// or is nextWindow still fully contained in the already-fetched buffer (a
// render-only pan)? Pure decision function — no IPC, no state. bufferRange and
// nextWindow are both {startMs,endMs}; a null/absent bufferRange always
// requires a fetch (nothing loaded yet).
export function needsRefetch(bufferRange, nextWindow) {
  if (!bufferRange || !nextWindow) return true;
  return nextWindow.startMs < bufferRange.startMs || nextWindow.endMs > bufferRange.endMs;
}

// Compute the ±1-window buffer range to REQUEST from the read model for a
// given visible window + zoom (D1: "load ±1 window of buffer"). Future-clamped
// on the end the same way windowForZoom is, so the buffer never asks for a
// window past today.
export function bufferRangeFor(win, zoom, { nowMs = Date.now() } = {}) {
  if (!win || !isValidZoom(zoom)) return win;
  const spanMs = ZOOM_SPANS[zoom] * 86400000;
  const todayMs = Date.parse(_isoDay(nowMs) + 'T00:00:00Z');
  const startMs = win.startMs - spanMs;
  let endMs = win.endMs + spanMs;
  if (endMs > todayMs) endMs = todayMs;
  return { startMs, endMs };
}

// Human window label, e.g. "Apr 7 – Jul 6".
export function windowLabel(win) {
  if (!win) return '';
  const fmt = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(win.startMs)} – ${fmt(win.endMs)}`;
}

// ── Frac math (SCOPE §2 VERB 4 / the brush) ─────────────────────────────────
//
// dateToFrac(dateIso, win) → 0..1 fraction of dateIso's position within win, or
// null if either input is unusable. Shared by scope-brush.js (mapping a drag's
// x position back to a date) and any chart wanting to render a scope-window
// highlight band without duplicating the frac formula (the SAME formula
// adapters/timeline-adapter.js's impactOverlayFromResponse already used
// locally as `_frac` — centralized here, not re-derived a third time).
export function dateToFrac(dateIso, win) {
  const ms = _dayMs(dateIso);
  if (!Number.isFinite(ms) || !win || !Number.isFinite(win.startMs) || !Number.isFinite(win.endMs)) return null;
  const span = win.endMs - win.startMs;
  if (span <= 0) return null;
  return (ms - win.startMs) / span;
}

// fracToDate(frac, win) → the ISO day (YYYY-MM-DD) at the given 0..1 fraction
// of win, clamped to [0,1] so an out-of-plot drag position still resolves to
// the nearest in-window edge (never an out-of-range/garbage date). Inverse of
// dateToFrac.
export function fracToDate(frac, win) {
  if (!win || !Number.isFinite(win.startMs) || !Number.isFinite(win.endMs)) return null;
  const clamped = Math.max(0, Math.min(1, Number(frac)));
  if (!Number.isFinite(clamped)) return null;
  const ms = win.startMs + clamped * (win.endMs - win.startMs);
  return _isoDay(ms);
}

// windowFromDates(startIso, endIso) → { startMs, endMs } | null. Builds a
// window directly from two ISO day strings (the brush's own commit shape —
// "drag start" and "drag end" are both real dates, not a zoom-preset span),
// swapping start/end if the drag ran right-to-left so the window is always
// well-ordered. Both dates invalid → null (honest no-op, caller keeps the
// current window).
export function windowFromDates(startIso, endIso) {
  const a = _dayMs(startIso);
  const b = _dayMs(endIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return a <= b ? { startMs: a, endMs: b } : { startMs: b, endMs: a };
}

// ── Shared control markup (Tier 1: the LOCAL vocabulary's UI) ───────────────
//
// zoomControl(current, { action }) → the segmented 2W/M/Q/Y rail. Both
// Timeline and Explore render this exact markup (same data-action contract,
// same option set) so learning the gesture on one screen transfers to the
// other (INTERACTION-SPEC's "one language" framing) — `action` defaults to
// 'timeline-set-zoom' for Timeline's own back-compat call site, but a caller
// (Explore) may pass its own action name so its handler stays scoped to its
// own screen's actions map.
const ZOOM_SEG_OPTIONS = ZOOM_OPTIONS.map((value) => ({ value, label: value }));

export function zoomControl(current, { action = 'timeline-set-zoom' } = {}) {
  return segmented(action, ZOOM_SEG_OPTIONS, current || 'Q');
}

// pagingControl(win, { pageAction, jumpAction, atCap, todayIso }) → the
// prev/label/next + jump-to-date row. `pageAction` fires with data-dir=prev|
// next; `jumpAction` fires on the <input type=date>'s change. Escapes the
// rendered window label (dates are internally-computed, never user text, but
// this module follows the same escape-everything convention as every other
// view-adjacent helper regardless).
export function pagingControl(win, {
  pageAction = 'timeline-page', jumpAction = 'timeline-jump-date',
  atCap = false, todayIso = null,
} = {}) {
  const today = todayIso || new Date().toISOString().slice(0, 10);
  const jumpValue = win ? _isoDay(win.endMs) : today;
  return `
    <div class="tsc-paging">
      <button class="icon-btn" data-action="${escapeHtml(pageAction)}" data-dir="prev" aria-label="Previous period">${icon('chevron-left', { size: 14 })}</button>
      <span class="tsc-window-label">${escapeHtml(windowLabel(win))}</span>
      <button class="icon-btn" data-action="${escapeHtml(pageAction)}" data-dir="next" aria-label="Next period"${atCap ? ' disabled aria-disabled="true" title="No future data to show"' : ''}>${icon('chevron-right', { size: 14 })}</button>
    </div>
    <input class="tsc-jump-date" type="date" data-action="${escapeHtml(jumpAction)}" value="${escapeHtml(jumpValue)}" max="${escapeHtml(today)}" aria-label="Jump to date" />`;
}

// ── SCOPES: ONE window vocabulary, anchored on the data (u10, 2026-09-25) ───
//
// AUDIT gap1-07: "90 days" meant different windows on different screens (7+
// preset vocabularies, three anchors, one of them the wall clock). A Wave 2
// chart names its window from this list and anchors it on the DATASET date
// (the artist's newest capture, adapters/_shared/dataset-clock.js), never on
// Date.now(): two screens showing "12 weeks" then end on the same day even
// when captures are stale. Weekly windows are whole weeks, because the weekly
// check (Rule W) is the product's rhythm.
export const SCOPES = Object.freeze([
  Object.freeze({ key: '4w', days: 28, label: '4 weeks' }),
  Object.freeze({ key: '12w', days: 84, label: '12 weeks' }),
  Object.freeze({ key: '26w', days: 182, label: '26 weeks' }),
  Object.freeze({ key: '52w', days: 364, label: '52 weeks' }),
  Object.freeze({ key: 'all', days: null, label: 'All readings' }),
]);

/**
 * resolveScope(key, { anchor, first }) → { key, label, from, to, days } | null
 *   anchor  the dataset date (YYYY-MM-DD or ISO) the window ends on — REQUIRED;
 *           no anchor → null (a window is never guessed from the wall clock).
 *           An instant is placed on its CENTRAL day (kernel dayKey), the day
 *           the chart kernel files a reading at that instant under (2026-09-25
 *           w0bi: slicing the ISO string put 03:00Z on the next UTC day)
 *   first   the first reading's day, used by 'all' (and to report a window
 *           that starts before any reading was taken)
 * `days` is the calendar span from→to inclusive of both reading days minus one
 * (to − from), matching fmtWindow's covered period.
 */
export function resolveScope(key, { anchor = null, first = null } = {}) {
  const scope = SCOPES.find((s) => s.key === key);
  const endMs = _dayMs(anchor != null && anchor !== '' ? dayKey(anchor) : null);
  if (!scope || !Number.isFinite(endMs)) return null;
  const to = _isoDay(endMs);
  if (scope.days === null) {
    const firstMs = _dayMs(first != null && first !== '' ? dayKey(first) : null);
    if (!Number.isFinite(firstMs) || firstMs > endMs) return null;
    return { key: scope.key, label: scope.label, from: _isoDay(firstMs), to, days: Math.round((endMs - firstMs) / 86400000) };
  }
  const from = _isoDay(endMs - scope.days * 86400000);
  return { key: scope.key, label: scope.label, from, to, days: scope.days };
}
