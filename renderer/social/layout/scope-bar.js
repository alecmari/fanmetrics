// layout/scope-bar.js — the top bar's scope bar (1.9 Plan B, Task 20, F5;
// docs/PLAN-1.9.md §5.7 "Scope bar"; rulings R87 to R92).
//
// Pure: model in, HTML out. No state, no DOM, no window.api. app.js owns the
// actions; layout/shell.js places the markup in the top bar's left group.
//
//   renderScopeBar({ scope, compareOpen, compareCount }) -> the bar: the kit
//     segmented control (K2, size sm: the equal columns are sized by "Custom",
//     and at md the five of them alone ran 350 px, more than the left group
//     has beside the pill at 1024 and 1280; sm keeps every label) with the
//     five ranges, then the Compare kit button (K1).
//   renderScopeCustomPanel({ scope, from, to, fromError, toError }) -> the
//     Custom range popover's content: two kit text fields and Apply, drawn on
//     the source card's plane (K6) so the two read as one family.
//   checkCustomRange(from, to) -> { ok, startIso, endIso, fromError, toError }.
//   scopeRevealLeft(...) -> where the narrow bar's tab box scrolls to show a tab.
//
// ACTIONS. Every tab carries data-action="scope-set" and data-preset; the
// Custom tab is also a press-only popover trigger (data-pop="scope:custom",
// the K6 engine in components/popover.js opens it). Compare is the existing
// compare-toggle. The artist is NOT in the bar (ruling R92): the switcher is
// in the sidebar.
//
// MOTION ACROSS A REBUILD. The shell rebuilds the bar from this string, so the
// moving pill is carried by components/kit-seg-carry.js. Its key for this
// control is "scope-set|<n>": the n-th id-less kit segmented control whose
// tabs carry scope-set. The top bar comes before <main> in the document, so
// this bar is always n = 0, render after render (no screen draws a kit
// segmented control with scope-set).
import * as kit from '../components/kit/index.js';
import { popPressAttrs } from '../components/kit/source-card.js';
import { escapeHtml } from '../lib.js';
import { icon } from '../icons.js';
import { scopePresetOf, scopeWords, scopeToday } from '../core/scope-state.js';
import { windowLabel } from '../components/time-scope.js';

export const SCOPE_CUSTOM_POP = 'scope:custom';
export const SCOPE_BAR_ID = 'scopecap';
export const SCOPE_FROM_ID = 'scope-from';
export const SCOPE_TO_ID = 'scope-to';

/** The five options, in the bar's order. `value` is the preset id. */
export const SCOPE_BAR_OPTIONS = Object.freeze([
  Object.freeze({ value: '7d', label: '7d' }),
  Object.freeze({ value: '28d', label: '28d' }),
  Object.freeze({ value: '90d', label: '90d' }),
  Object.freeze({ value: 'all', label: 'All' }),
  Object.freeze({ value: 'custom', label: 'Custom' }),
]);

// The words a person reads for each tab (the labels are short on purpose).
// Each name starts with the tab's visible label, so a person who says what
// they see ("press 28d") still reaches it.
const TAB_NAMES = Object.freeze({ '7d': '7d, last 7 days', '28d': '28d, last 28 days', '90d': '90d, last 90 days', all: 'All time', custom: 'Custom range' });

// The tray's own words for pinning (components/compare-tray.js and the pin
// buttons it collects from: "Pin … to compare").
export const COMPARE_OFF_NAME = 'Compare. Nothing is pinned yet: pin something to compare first';
// Its tip: the name and the reason in the same words, short enough for a tip
// (the kit's 60 characters).
export const COMPARE_OFF_TIP = 'Compare: pin something to compare first';

/** Adds attributes to the first opening tag of `html` (kit markup). */
function withAttrs(html, tag, attrs) {
  const open = `<${tag}`;
  const at = html.indexOf(open);
  if (at === -1) return html;
  return html.slice(0, at + open.length) + attrs + html.slice(at + open.length);
}

function compareButton({ compareOpen, compareCount }) {
  const n = Number.isInteger(compareCount) && compareCount > 0 ? compareCount : 0;
  const glyph = icon('compare', { size: 16 });
  if (!n) {
    // Off (ruling R124): aria-disabled, not `disabled`, so it stays in the
    // Tab order and takes hover; no data-action, so a press, Enter or Space
    // does nothing; the tip says what it is and why it is off.
    const off = kit.button({ label: 'Compare', icon: glyph, kind: 'quiet', size: 'sm', disabled: true, offFocusable: true });
    return withAttrs(off, 'button', ` aria-label="${escapeHtml(COMPARE_OFF_NAME)}"${kit.tip(COMPARE_OFF_TIP)}`);
  }
  const name = `Compare, ${n} pinned`;
  // The bar shows at most "9+" (R134: the top bar's floors are measured with
  // one digit and a plus); the name keeps the true number.
  const shown = n > 9 ? '9+' : String(n);
  const on = kit.button({ label: 'Compare', icon: glyph, kind: 'quiet', size: 'sm', action: 'compare-toggle' });
  const withCount = on.replace('</button>', `<span class="scope-bar__count" aria-hidden="true">${escapeHtml(shown)}</span></button>`);
  return withAttrs(withCount, 'button',
    ` aria-label="${escapeHtml(name)}" aria-pressed="${compareOpen ? 'true' : 'false'}"${kit.tip('Compare', { keys: ['⇧', 'C'] })}`);
}

/**
 * scopeClearName(scope, now) -> the Clear control's accessible name, saying what it
 * clears: "Clear the time range, Last 28 days" (a preset, in its words) or
 * "Clear the time range, Oct 1 to Nov 9" (any other scope, its dates, with
 * their years when scopeDatesWords gives them).
 * 1.9 Plan D Task 8a: the shell's old in-<main> scope chip is gone; this is
 * the one place a set scope is cleared.
 */
export function scopeClearName(scope, now = Date.now()) {
  const words = scopeWords(scope);
  if (words) return `Clear the time range, ${words}`;
  const dates = scopeDatesWords(scope, now);
  return dates ? `Clear the time range, ${dates}` : 'Clear the time range';
}

const _datedScope = (scope) => !!scope && typeof scope === 'object'
  && Number.isFinite(scope.startMs) && Number.isFinite(scope.endMs);

/**
 * scopeDatesWords(scope, now = Date.now()) -> "Oct 1 to Nov 9" for a scope
 * with two readable ends, else ''. components/time-scope.js windowLabel's
 * dates, with " to " for its dash: the words the Clear's name and the Custom
 * tab both use. When either end is not in the current Central year, or the
 * two ends are in different years, both ends say their years ("Dec 20, 2025
 * to Jan 10, 2026"; controller's year ruling), so a window is never read as
 * a shorter or a later one.
 */
export function scopeDatesWords(scope, now = Date.now()) {
  if (!_datedScope(scope)) return '';
  const year = (ms) => new Date(ms).getUTCFullYear();
  const current = Number(scopeToday(now).slice(0, 4));
  const a = year(scope.startMs);
  const b = year(scope.endMs);
  if (a !== b || a !== current) return _fullDates(scope);
  return windowLabel(scope).replace(' \u2013 ', ' to ');
}

// "Oct 1, 2026 to Nov 9, 2026": the Custom tab's tip, with both years, so a
// range that crosses a year is never read as a shorter one (fix wave S7-F).
function _fullDates(scope) {
  if (!_datedScope(scope)) return '';
  const f = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${f(scope.startMs)} to ${f(scope.endMs)}`;
}

function clearButton(scope, now) {
  if (!scope || typeof scope !== 'object') return '';
  const html = kit.button({ label: 'Clear', kind: 'quiet', size: 'sm', action: 'scope-clear', ariaLabel: scopeClearName(scope, now) });
  return `<span class="scope-bar__clear">${html}</span>`;
}

/**
 * renderScopeBar({ scope, compareOpen, compareCount, now }) -> string. `now`
 * (default the wall clock) only decides whether a dated tab says its years.
 * `scope` is state.globalScope ({ startMs, endMs, preset } | null). No scope
 * marks no tab; a scope that is not one of the four presets marks Custom.
 */
export function renderScopeBar({ scope = null, compareOpen = false, compareCount = 0, now = Date.now() } = {}) {
  const current = scopePresetOf(scope);
  // Fix wave S7-F (review I2, controller ruling): while a custom scope is set
  // the Custom tab's visible label IS its dates, so the window a number is
  // for is always on screen; its name says the dates and its tip says them
  // with their years. data-scope-dates is the CSS hook (13-shell-scope.css).
  const dates = current === 'custom' ? scopeDatesWords(scope, now) : '';
  // The yeared form is 65 px wider (measured): its own CSS hook for the rungs.
  const years = !!dates && /, \d{4} to /.test(dates);
  const options = SCOPE_BAR_OPTIONS.map((o) => ({
    value: o.value,
    label: o.value === 'custom' && dates ? dates : o.label,
    dataAttrs: o.value === 'custom'
      ? { preset: o.value, pop: SCOPE_CUSTOM_POP, 'pop-press': '', ...(dates ? { 'scope-dates': '' } : {}), ...(years ? { 'scope-years': '' } : {}) }
      : { preset: o.value },
  }));
  let seg = kit.segmented({ action: 'scope-set', options, current, ariaLabel: 'Time range', size: 'sm' });
  // Each tab's spoken name in words ("28d" alone reads as "28 d"); the Custom
  // tab also says it opens a popover (the engine keeps aria-expanded current).
  for (const o of SCOPE_BAR_OPTIONS) {
    const mark = ` data-value="${o.value}"`;
    const pop = o.value === 'custom' ? popPressAttrs({ pop: SCOPE_CUSTOM_POP, controls: 'pop' }).replace(` data-pop="${SCOPE_CUSTOM_POP}" data-pop-press`, '') : '';
    const dated = o.value === 'custom' && dates;
    const name = dated ? `${TAB_NAMES.custom}, ${dates}` : TAB_NAMES[o.value];
    const tipAttr = dated ? kit.tip(`${TAB_NAMES.custom}, ${_fullDates(scope)}`) : '';
    seg = seg.replace(mark, `${mark} aria-label="${escapeHtml(name)}"${tipAttr}${pop}`);
  }
  const words = scopeWords(scope);
  const status = words ? ` data-scope-words="${escapeHtml(words)}"` : '';
  // The tabs sit in their own box (.scope-bar__tabs): at wide widths it is
  // display: contents and draws nothing; in a narrow top bar it is the box the
  // range tabs scroll sideways in (ruling R140, 13-shell-scope.css).
  return `<div class="scope-bar" role="group" aria-label="Scope"${status}>`
    + `<div class="scope-bar__tabs">${seg}</div>`
    + clearButton(scope, now)
    + `<span class="scope-bar__compare">${compareButton({ compareOpen, compareCount })}</span>`
    + '</div>';
}

/**
 * scopeBarHash(barHtml) -> a short deterministic string of the bar's markup
 * (FNV-1a, 32 bits, hex). The shell writes it as the scope capsule's island
 * hash (core/islands.js, kind 'chrome-pop'): a top-bar repaint that leaves the
 * bar's own markup unchanged puts the same live node back, so the Custom
 * tab that anchors an open Custom range popover stays connected and the
 * popover (and the dates typed into it) stays open (final review A2 I-1). Any
 * change to the bar's markup changes the hash, and the fresh node wins (R1).
 */
export function scopeBarHash(barHtml) {
  const s = String(barHtml == null ? '' : barHtml);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `scope-${h.toString(16).padStart(8, '0')}`;
}

/**
 * scopeRevealLeft({ scrollLeft, clientWidth, start, end }) -> the scrollLeft
 * that shows the span [start, end] (content px from the scroll box's start)
 * whole, moving as little as it can: unchanged when it already shows. A span
 * wider than the box lines up its start. The narrow top bar scrolls its range
 * tabs (ruling R140), and the shell calls this to bring the selected tab into
 * view after a render and a focused tab on focus.
 */
export function scopeRevealLeft({ scrollLeft = 0, clientWidth = 0, start = 0, end = 0 } = {}) {
  const at = Number(scrollLeft) || 0;
  const w = Number(clientWidth) || 0;
  const a = Number(start) || 0;
  const b = Math.max(a, Number(end) || 0);
  if (a < at || b - a > w) return Math.max(0, a);
  if (b > at + w) return Math.max(0, b - w);
  return at;
}

// A range tab inside the bar's own box (the narrow top bar scrolls it).
const SCOPE_TAB_IN_BOX = `#${SCOPE_BAR_ID} .scope-bar__tabs [role="tab"]`;

/**
 * bindScopeTabReveal(doc, reveal) -> unbind. A tab that takes focus from the
 * keyboard is brought into view in the narrow bar's box (`reveal(tab)`).
 * SHARED-F4 (live look): a tab focused by a pointer press is NOT moved while
 * the press is held. The press focuses the tab on pointer-down; scrolling the
 * box then moved the tab out from under the pointer, so pointer-up landed on
 * another element, the browser sent the click to their common parent, and the
 * first press on a partly hidden tab did nothing. The press acts on the tab
 * where it is; the render after it shows the selected tab whole.
 */
export function bindScopeTabReveal(doc, reveal) {
  if (!doc || typeof doc.addEventListener !== 'function' || typeof reveal !== 'function') return () => {};
  let pressing = false;
  const inBox = (t) => !!(t && typeof t.closest === 'function' && t.closest(SCOPE_TAB_IN_BOX));
  const down = (e) => { pressing = inBox(e && e.target); };
  const up = () => { pressing = false; };
  const focus = (e) => {
    const t = e && e.target;
    if (pressing || !inBox(t)) return;
    reveal(t.closest(SCOPE_TAB_IN_BOX));
  };
  doc.addEventListener('pointerdown', down, true);
  doc.addEventListener('pointerup', up, true);
  doc.addEventListener('pointercancel', up, true);
  doc.addEventListener('focusin', focus);
  return () => {
    doc.removeEventListener('pointerdown', down, true);
    doc.removeEventListener('pointerup', up, true);
    doc.removeEventListener('pointercancel', up, true);
    doc.removeEventListener('focusin', focus);
  };
}

// ── the Custom range popover ────────────────────────────────────────────────

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** parseScopeDay('2026-11-01') -> '2026-11-01'; anything unreadable -> null. */
export function parseScopeDay(value) {
  const s = value == null ? '' : String(value).trim();
  const m = ISO_DAY.exec(s);
  if (!m) return null;
  const ms = Date.parse(`${s}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === s ? s : null;
}

export const DATE_HINT = 'Like 2026-11-01';
export const DATE_UNREADABLE = 'Use a date like 2026-11-01.';
export const DATE_ORDER = 'The end comes before the start. Pick an end on or after the start.';

/**
 * checkCustomRange(from, to) -> { ok: true, startIso, endIso } or
 * { ok: false, fromError, toError } with the words each field shows.
 */
export function checkCustomRange(from, to) {
  const a = parseScopeDay(from);
  const b = parseScopeDay(to);
  const fromError = a ? null : DATE_UNREADABLE;
  let toError = b ? null : DATE_UNREADABLE;
  if (a && b && b < a) toError = DATE_ORDER;
  if (fromError || toError) return { ok: false, fromError, toError };
  return { ok: true, startIso: a, endIso: b };
}

const isoOf = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : '');

/**
 * customPrefill(scope) -> { from, to }: what the Custom fields start from,
 * the current scope's window (a preset's too; blank for none, or for All
 * time's open start). Apply with the fields still equal to this changes
 * nothing (a preset stays that preset).
 */
export function customPrefill(scope) {
  const s = scope && typeof scope === 'object' ? scope : null;
  return { from: s ? isoOf(s.startMs) : '', to: s ? isoOf(s.endMs) : '' };
}

/**
 * customUnchanged(scope, from, to) -> true when Apply has nothing to change:
 * there is a scope, its window prefilled something, and both fields still
 * read what was prefilled (a preset stays that preset). With no scope, or
 * nothing prefilled, blank fields are not "unchanged": Apply shows the field
 * errors as before.
 */
export function customUnchanged(scope, from, to) {
  const pre = customPrefill(scope);
  if (!pre.from && !pre.to) return false;
  return String(from == null ? '' : from).trim() === pre.from
    && String(to == null ? '' : to).trim() === pre.to;
}

/**
 * focusStaysHome(active, { body, barId, popOpen }) -> true when focus may
 * still be moved to the Custom tab after Apply: it is nowhere (null, <body>,
 * the document), on a node the re-render removed, inside the scope bar, or
 * still in the Custom range popover once that has closed (`popOpen` false:
 * its Apply button keeps focus until the browser's own focus fix-up). A
 * popover open again (`popOpen` true) is the reader's: focus there stays.
 * Anywhere else the reader moved it in the meantime, and it stays there.
 */
export function focusStaysHome(active, { body = null, barId = SCOPE_BAR_ID, popOpen = false } = {}) {
  if (!active || active === body) return true;
  if (active.nodeName === 'HTML' || active.nodeName === 'BODY') return true;
  if (active.isConnected === false) return true;
  if (typeof active.closest !== 'function') return false;
  if (active.closest(`#${barId}`)) return true;
  return !popOpen && !!active.closest('.scope-pop');
}

// The bar's roving stop (the one tab in the Tab order) and its selected tab.
export const SCOPE_ROVING_TAB = '[role="tab"][tabindex="0"]';
export const SCOPE_SELECTED_TAB = '[role="tab"][aria-selected="true"]';

/**
 * focusScopeTab(doc, selector, { popOpen, raf, barId }) -> Promise<tab|null>.
 * After a press that rebuilds the bar (Clear, Apply, a chart's reset), puts
 * focus on `#<barId> <selector>` (else the bar's roving stop) once the
 * render has settled: render's own focus restore runs on a double rAF, so
 * this waits one frame more. Only while focus is still home
 * (focusStaysHome): a reader who moved on keeps their place. `popOpen` may
 * be a function, read at that frame. Touches only the document it is given.
 */
export function focusScopeTab(doc, selector = SCOPE_ROVING_TAB, { popOpen = false, raf, barId = SCOPE_BAR_ID } = {}) {
  const frame = typeof raf === 'function' ? raf : (fn) => setTimeout(fn, 16);
  return new Promise((resolve) => {
    frame(() => frame(() => frame(() => {
      const open = typeof popOpen === 'function' ? !!popOpen() : !!popOpen;
      let tab = null;
      if (doc && focusStaysHome(doc.activeElement, { body: doc.body, barId, popOpen: open })) {
        tab = doc.querySelector(`#${barId} ${selector || SCOPE_ROVING_TAB}`)
          || doc.querySelector(`#${barId} ${SCOPE_ROVING_TAB}`);
      }
      if (tab && typeof tab.focus === 'function') tab.focus();
      resolve(tab || null);
    })));
  });
}

/** The two fields and their errors: the part Apply redraws in place. */
export function renderScopeCustomFields({ from = '', to = '', fromError = null, toError = null } = {}) {
  return '<div class="scope-pop__fields" data-scope-fields>'
    + kit.textField({ id: SCOPE_FROM_ID, label: 'From', value: from, placeholder: 'YYYY-MM-DD', error: fromError, hint: fromError ? null : DATE_HINT })
    + kit.textField({ id: SCOPE_TO_ID, label: 'To', value: to, placeholder: 'YYYY-MM-DD', error: toError })
    + '</div>';
}

/**
 * renderScopeCustomPanel({ scope, from, to, fromError, toError }) -> the
 * popover content. With no typed values the fields start from the current
 * scope's window (blank when there is none, or for All time).
 */
export function renderScopeCustomPanel({ scope = null, from, to, fromError = null, toError = null } = {}) {
  const pre = customPrefill(scope);
  const f = from != null ? from : pre.from;
  const t = to != null ? to : pre.to;
  return '<div class="kit-source-card scope-pop" data-pop-panel role="group" aria-labelledby="scope-pop-title">'
    + '<p class="scope-pop__title" id="scope-pop-title" tabindex="-1">Custom range</p>'
    + renderScopeCustomFields({ from: f, to: t, fromError, toError })
    + '<div class="scope-pop__acts">'
    + kit.button({ label: 'Apply', kind: 'primary', size: 'sm', action: 'scope-custom-apply' })
    + '</div></div>';
}
