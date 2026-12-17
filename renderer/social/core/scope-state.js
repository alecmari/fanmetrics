// renderer/social/core/scope-state.js — W-INT-3 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 4 SCOPE, §7 W-INT-3). Tier 2: the optional
// GLOBAL time-scope control.
//
// WHY A MODULE (mirrors core/drill-stack.js's rationale verbatim): the global
// scope is a small, pure state shape a test must be able to exercise without
// booting Electron or a DOM. Factory-shaped (exported functions over a plain
// object you pass in, not a hidden singleton) so callers/tests can exercise
// set/clear/apply round-trips directly, same posture as drill-stack.js.
//
// THE MODEL: `ctx.globalScope` is either `null` (off — the spec's default;
// "a screen's local override wins locally") or `{ startMs, endMs, preset }`
// (the SAME {startMs,endMs} shape components/time-scope.js's window functions
// already use everywhere, so a screen adopting the global scope never has to
// convert between two window shapes). `preset` is an optional zoom-preset id
// (from components/time-scope.js's ZOOM_OPTIONS) when the scope was set via a
// zoom-style control, or null when set via a raw brush drag (an arbitrary
// date range with no matching preset).
//
// THIS MODULE NEVER TOUCHES state/ctx/IPC/the DOM ITSELF — it is pure
// data-in, data-out. The caller (screens' handlers.js + app.js's ctx build)
// owns the one shared `ctx.globalScope` value and calls into this module to
// compute NEW values from OLD ones (house rule 3: immutable-style mutation).
import { windowForZoom, windowFromDates, isValidZoom } from '../components/time-scope.js';
import { dayKey } from '../lib/passport-format.js';

/**
 * setScopeFromZoom(zoom, opts) → a fresh { startMs, endMs, preset } scope from
 * a zoom preset (mirrors time-scope.js's windowForZoom exactly, plus the
 * preset tag). Invalid zoom → null (caller's scope stays whatever it was).
 */
export function setScopeFromZoom(zoom, opts = {}) {
  if (!isValidZoom(zoom)) return null;
  const win = windowForZoom(zoom, opts);
  if (!win) return null;
  return { startMs: win.startMs, endMs: win.endMs, preset: zoom };
}

/**
 * setScopeFromBrush(startIso, endIso) → a fresh { startMs, endMs, preset:null }
 * scope from two ISO day strings (the brush's own commit shape — an arbitrary
 * date range with no matching zoom preset). Either date invalid → null
 * (honest no-op; caller keeps the current scope).
 */
export function setScopeFromBrush(startIso, endIso) {
  const win = windowFromDates(startIso, endIso);
  if (!win) return null;
  return { startMs: win.startMs, endMs: win.endMs, preset: null };
}

/** clearScope() → null (the "off" state — every screen falls back to its own local default). */
export function clearScope() {
  return null;
}

/**
 * asWindow(scope) → { startMs, endMs } | null — strips the `preset` tag so a
 * screen that only cares about the plain window shape (e.g. to pass straight
 * into a read-model range) doesn't need to know about the scope wrapper.
 */
export function asWindow(scope) {
  if (!scope || !Number.isFinite(scope.startMs) || !Number.isFinite(scope.endMs)) return null;
  return { startMs: scope.startMs, endMs: scope.endMs };
}

/**
 * scopeRangeDays(scope) → the inclusive day-span of a scope window, or null.
 * Convenience for a screen (e.g. Explore) that wants to map the shared scope
 * onto its own `rangeDays`-shaped config rather than an absolute window.
 */
export function scopeRangeDays(scope) {
  const win = asWindow(scope);
  if (!win) return null;
  return Math.max(1, Math.round((win.endMs - win.startMs) / 86400000) + 1);
}

/**
 * scopesEqual(a, b) → true when two scope values (or two nulls) describe the
 * SAME window — used by a re-trigger guard so a screen only re-fires its load
 * once per REAL scope change, never on a render that merely re-passes the same
 * value (INTERACTION-SPEC §9 verification item 7: "no per-keystroke/no-op
 * re-render"; here specialized to "no thrash on an unchanged scope").
 */
export function scopesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.startMs === b.startMs && a.endMs === b.endMs;
}

// ── 1.9 Plan B, Task 20 (F5): the top bar's range presets (ruling R88) ──────
//
// The scope bar (layout/scope-bar.js) offers five ranges. The first four are
// windows that END at the start of today and reach back that many days.
// TODAY IS THE CENTRAL DAY (SHARED-F I5): every data day in the app is a day
// on the America/Chicago calendar, so a preset window must never end on a
// day that has not begun there (after 18:00 Central in winter the UTC date
// is already tomorrow). The scope's milliseconds stay the UTC midnight of
// that calendar day, so windowLabel, scopeDays and every stored scope read
// as before; 'all' has no
// lower bound (`startMs: null`, so asWindow() reads it as "no window" and a
// screen falls back to everything it holds); 'custom' has no window until the
// person gives one (scopeFor returns null; the Custom popover applies it
// through setScopeFromBrush). Older vocabularies (ZOOM_OPTIONS, the
// time-scope SCOPES) are untouched.
//
// NOTE ON SPAN: endMs - startMs is exactly N days, so scopeRangeDays() of a
// 28d scope reads 29 (it counts both end days). A preset scope is therefore
// always printed in words (scopeWords), never as a date range.
export const SCOPE_PRESETS = Object.freeze(['7d', '28d', '90d', 'all', 'custom']);
const PRESET_DAYS = Object.freeze({ '7d': 7, '28d': 28, '90d': 90 });
const PRESET_WORDS = Object.freeze({ '7d': 'Last 7 days', '28d': 'Last 28 days', '90d': 'Last 90 days', all: 'All time' });
const DAY = 86400000;

/** scopeToday(now = Date.now()) -> 'YYYY-MM-DD', the Central calendar day of `now`. */
export function scopeToday(now) {
  const n = Number.isFinite(now) && now > 0 ? now : Date.now();
  return dayKey(n) || new Date(n).toISOString().slice(0, 10);
}

// The UTC midnight of the Central today: the end of every preset window.
function _todayMs(now) {
  return Date.parse(scopeToday(now) + 'T00:00:00Z');
}

/**
 * scopeFor(preset, now) -> { startMs, endMs, preset } | null.
 * '7d' | '28d' | '90d': N days back from the start of today. 'all': startMs
 * null. 'custom': null (no window until the person gives one). Any other
 * preset throws. Pure: `now` is a number of ms.
 */
export function scopeFor(preset, now) {
  if (!SCOPE_PRESETS.includes(preset)) throw new Error(`scopeFor: unknown preset "${preset}" (one of ${SCOPE_PRESETS.join(', ')})`);
  if (preset === 'custom') return null;
  const endMs = _todayMs(now);
  if (preset === 'all') return { startMs: null, endMs, preset };
  return { startMs: endMs - PRESET_DAYS[preset] * DAY, endMs, preset };
}

/**
 * setScopeFromPreset(preset, now = Date.now()) -> a fresh scope, or null for
 * 'custom' and for anything that is not a preset (the caller's scope stays
 * as it was; the same posture as setScopeFromZoom). `now` defaults to the
 * same wall clock setScopeFromZoom's windowForZoom reads.
 */
export function setScopeFromPreset(preset, now = Date.now()) {
  if (!SCOPE_PRESETS.includes(preset) || preset === 'custom') return null;
  return scopeFor(preset, now);
}

/**
 * scopePresetOf(scope) -> the bar's current option: null for no scope, the
 * preset for a preset scope, 'custom' for any other scope (a brush, a zoom,
 * a typed range).
 */
export function scopePresetOf(scope) {
  if (!scope || typeof scope !== 'object') return null;
  return Object.hasOwn(PRESET_WORDS, scope.preset) ? scope.preset : 'custom';
}

/** scopeWords(scope) -> 'Last 28 days' | 'All time' | … for a preset scope, else null. */
export function scopeWords(scope) {
  const p = scopePresetOf(scope);
  return p && p !== 'custom' ? PRESET_WORDS[p] : null;
}

// ── 1.9 Plan D Task 8b: a chart on another window ───────────────────────────
//
// A time chart takes its window from, in order: its own window (a brush or a
// zoom a person kept on purpose, state.chartWindows[chartId]), else the
// scope, else the screen's own default. Days are 'YYYY-MM-DD', read off the
// scope's UTC midnights (each one the start of a Central day, above). The
// window only says which days a chart covers: the chart keeps its own source
// and freshness, and a day with no value stays a gap.

const _utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const _isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

/**
 * scopeDays(scope) -> { from: 'YYYY-MM-DD' | null, to: 'YYYY-MM-DD' } | null.
 * null for no scope (or one with no readable end); from: null for All; the
 * days are the UTC days of startMs and endMs.
 */
export function scopeDays(scope) {
  if (!scope || typeof scope !== 'object' || !Number.isFinite(scope.endMs)) return null;
  if (scope.startMs == null) return { from: null, to: _utcDay(scope.endMs) };
  if (!Number.isFinite(scope.startMs)) return null;
  return { from: _utcDay(scope.startMs), to: _utcDay(scope.endMs) };
}

function _ownWindow(ctx, chartId) {
  const map = ctx && ctx.chartWindows && typeof ctx.chartWindows === 'object' ? ctx.chartWindows : null;
  if (!map || chartId == null || !Object.hasOwn(map, String(chartId))) return null;
  const w = map[String(chartId)];
  if (!w || typeof w !== 'object' || !_isDay(w.to) || !(w.from === null || _isDay(w.from))) return null;
  return { from: w.from, to: w.to };
}

/**
 * chartWindowFor(ctx, chartId, fallback) -> { from, to, source }.
 * source 'chart': the chart's own window; 'scope': the scope's days;
 * 'screen': `fallback`, the screen's default { from, to }.
 */
export function chartWindowFor(ctx, chartId, fallback) {
  const own = _ownWindow(ctx, chartId);
  if (own) return { ...own, source: 'chart' };
  const days = scopeDays(ctx ? ctx.scope : null);
  if (days) return { ...days, source: 'scope' };
  const f = fallback && typeof fallback === 'object' ? fallback : {};
  return { from: f.from ?? null, to: f.to ?? null, source: 'screen' };
}

/** setChartWindow(state, chartId, { from, to }): keeps a chart's own window. */
export function setChartWindow(state, chartId, { from = null, to = null } = {}) {
  if (!state || typeof state !== 'object' || chartId == null) return;
  const map = state.chartWindows && typeof state.chartWindows === 'object' ? state.chartWindows : {};
  state.chartWindows = { ...map, [String(chartId)]: { from, to } };
}

/** clearChartWindow(state, chartId): the chart follows the scope again. */
export function clearChartWindow(state, chartId) {
  if (!state || typeof state !== 'object') return;
  const map = state.chartWindows && typeof state.chartWindows === 'object' ? { ...state.chartWindows } : {};
  if (chartId != null) delete map[String(chartId)];
  state.chartWindows = map;
}
