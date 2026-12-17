// components/pane-split.js — unit 1.3, the resizable pane splitter
// (DESIGN-1.6 §1.5 "Resizable panes", §3.2 "Splitter", §5.4 "Shared split",
// §7 hit areas).
//
// WHAT IT IS. One list pane (the "lead") and one detail pane, separated by a
// native macOS-style divider: a 1px hairline with a 9px hit area, the
// col-resize cursor, a focus ring for the keyboard and nothing else. No grip
// is drawn and hover never tints the line (the mock's IDE-style accent fill is
// a listed defect, DESIGN-1.6 §9).
//
//   Pointer   drags 1:1 with no easing. Between the collapse threshold and the
//             lead minimum the width stops at the minimum (a soft edge);
//             dragged below the threshold the lead snaps closed.
//   Keyboard  role="separator", focusable. ←/→ 16px, ⇧←/⇧→ 64px, Home = the
//             minimum, End = the maximum, Enter hides or shows the list.
//   Double-click  hides or shows the list, as a macOS split view does
//             (§5.4 "snap-collapse ... on double-click"). ⌥-double-click puts
//             the width back to its default and shows the list.
//             ORCHESTRATOR RULING (2026-09-25, w1ai-b): DESIGN-1.6 §5.4 is the
//             behaviour — plain double-click = hide/show, ⌥-double-click =
//             reset. The unit brief's "double-click to reset" is superseded.
//             Every mount uses the default; the `doubleClick: 'reset'` option
//             remains only as a tested escape hatch and no screen passes it.
//   ⌥⌘S       hides or shows the list of the split that owns focus, else the
//             split mounted last (§1.5; ⌃⌘S belongs to the app sidebar). It
//             never fires while focus is in a text field (the keystroke is
//             the field's), w1ai-b 2026-09-25.
//   Toggle    any element carrying `data-pane-split-toggle="<key>"` hides or
//             shows that split. The button gets aria-expanded and never a tint.
//
// MOTION. The pointer path writes the width straight through (no transition).
// Only a collapse or an expand animates, on the smooth spring token
// (--spring-smooth-dur, 08-workbench.css). Reduce Motion and the Instant
// profile snap: this module checks both before arming the animation, and the
// stylesheet drops the transition under both as a second guard.
//
// PERSISTENCE. Per screen family, per Mac: one localStorage entry,
// `sa_pane_split` = { [key]: { w, collapsed } }. `w` is the width the person
// chose, not the width a narrow window currently allows; the grid clamps the
// displayed width in CSS (min(), 08-workbench.css), so a window that grows
// again gets the chosen width back. Every read and write is try/caught and a
// module mirror keeps the state for the session when storage is unavailable.
// readPaneSplitPrefs() exists for the settings export (not wired here).
//
// WHY THE LISTENERS ARE DOCUMENT-LEVEL. render() replaces a screen's HTML
// wholesale, so a listener bound on a container dies with it. The screen
// renders paneSplitHtml() (which already carries the stored width, so the
// first paint is right and a re-render never flashes), and calls
// mountPaneSplit() after the swap. The module keeps ONE set of delegated
// listeners on the document, installed on first mount and removed when the
// last split is destroyed, and resolves the live container by its
// `data-pane-split` key on every event.
//
// ONE-EDGE PANES (w1ai-b 2026-09-25). The same divider, keys, persistence and
// listeners also resize a SINGLE pane from one of its edges, where the rest
// of the window is not a pane of this split: the Journal Inspector dock
// (§5.11 "380px (resizable 320–520)"). paneEdgeParts() returns the pane's
// attributes and its divider for a string-rendered view; `side: 'trailing'`
// means the pane sits on the right, so dragging LEFT widens it and ← steps
// wider; `collapsible: false` means the divider never hides the pane (Enter
// does nothing, double-click resets, ⌥⌘S skips it); `widthVar` names the
// custom property the width is written to; the bounds are measured against
// the pane's PARENT (`detailMin` is what the rest of the row keeps).
// listenPaneSplits(document) installs the delegated listeners without a
// mount, once, for such string-rendered panes.
//
// Renderer rules: vanilla ESM, HTML strings with escapeHtml on every
// interpolation, no inline handlers, no Node access.

import { escapeHtml } from '../lib.js';
import { capFirst } from '../lib/text-case.js';

// ── Constants ───────────────────────────────────────────────────────────────

export const PANE_SPLIT_STORAGE_KEY = 'sa_pane_split';

/** DESIGN-1.6 §5.4 measures. Every one is overridable per mount. */
export const PANE_SPLIT_DEFAULTS = Object.freeze({
  leadMin: 248,
  leadMax: 420,
  leadDefault: 296,
  // §5.4 "340 at ≥2200 detail width": the wide default applies only when
  // the detail pane that results (split − 340 − hairline) is itself at least
  // wideAt wide. A 2560 window with the 256px app sidebar open leaves a
  // 2304 split and a 1963 detail, so it gets 296 (the spec text wins over
  // the 2560 mock, §0). Fix round 2026-09-25 optimize-16 w1a.
  leadDefaultWide: 340,
  wideAt: 2200,
  detailMin: 640,
  collapseBelow: 200,
  step: 16,
  stepLarge: 64,
});

/** The hairline track. The hit area (9px) is drawn by CSS around it. */
export const DIVIDER_TRACK_PX = 1;

// How long to wait for the collapse transition before settling anyway (a
// transitionend can be lost when the node is replaced mid-flight).
const SETTLE_FALLBACK_MS = 900;

const KEY_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/i;

// ── Options ─────────────────────────────────────────────────────────────────

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * normalizeSplitOptions(opts) → a frozen, validated option set.
 * `min` may be a number (the lead minimum), [lead, detail] or {lead, detail}.
 * `max` may be a number (the lead maximum) or {lead}.
 */
export function normalizeSplitOptions(opts = {}) {
  const d = PANE_SPLIT_DEFAULTS;
  const key = String(opts.storageKey ?? opts.key ?? '').trim();
  if (!KEY_RE.test(key)) {
    throw new TypeError(`pane-split: storageKey must match ${KEY_RE} (got ${JSON.stringify(key)})`);
  }
  const min = opts.min;
  let leadMin = d.leadMin;
  let detailMin = d.detailMin;
  if (Array.isArray(min)) {
    leadMin = num(min[0], leadMin);
    detailMin = num(min[1], detailMin);
  } else if (min && typeof min === 'object') {
    leadMin = num(min.lead, leadMin);
    detailMin = num(min.detail, detailMin);
  } else if (min != null) {
    leadMin = num(min, leadMin);
  }
  const max = opts.max;
  let leadMax = d.leadMax;
  if (max && typeof max === 'object') leadMax = num(max.lead, leadMax);
  else if (max != null) leadMax = num(max, leadMax);
  if (leadMax < leadMin) leadMax = leadMin;

  const clampToRange = (v) => Math.min(leadMax, Math.max(leadMin, v));
  const leadDefault = clampToRange(num(opts.leadDefault ?? opts.default, d.leadDefault));
  const leadDefaultWide = clampToRange(num(opts.leadDefaultWide, Math.max(leadDefault, d.leadDefaultWide)));
  const collapseBelow = Math.min(num(opts.collapseBelow, d.collapseBelow), leadMin);

  return Object.freeze({
    key,
    leadMin,
    leadMax,
    detailMin,
    leadDefault,
    leadDefaultWide,
    wideAt: num(opts.wideAt, d.wideAt),
    collapseBelow,
    step: num(opts.step, d.step) || d.step,
    stepLarge: num(opts.stepLarge, d.stepLarge) || d.stepLarge,
    // Words for assistive tech and the toggle. "list" is the plain default.
    label: String(opts.label || 'list'),
    // What a plain double-click does (see the header). ⌥ does the other one.
    doubleClick: opts.doubleClick === 'reset' ? 'reset' : 'collapse',
    // One-edge panes (see the header). Defaults keep the two-pane split.
    side: opts.side === 'trailing' ? 'trailing' : 'leading',
    collapsible: opts.collapsible !== false,
    edge: opts.edge === true,
    widthVar: typeof opts.widthVar === 'string' && /^--[a-z0-9-]{1,40}$/i.test(opts.widthVar)
      ? opts.widthVar
      : '--wb-lead-w',
    paneId: typeof opts.paneId === 'string' && /^[a-z][a-z0-9_-]{0,63}$/i.test(opts.paneId)
      ? opts.paneId
      : `psplit-lead-${key}`,
  });
}

// ── Pure geometry ───────────────────────────────────────────────────────────

/**
 * leadBounds(containerWidth, o) → { min, max } for the lead pane in px.
 * The maximum honours both the lead maximum and the detail minimum; when the
 * window is too narrow for both minimums the lead keeps its own minimum and
 * the detail pane takes what is left (it never pushes the lead below it).
 */
export function leadBounds(containerWidth, o) {
  const cw = Number(containerWidth);
  const room = Number.isFinite(cw) && cw > 0 ? cw - o.detailMin - DIVIDER_TRACK_PX : o.leadMax;
  const max = Math.max(o.leadMin, Math.min(o.leadMax, Math.floor(room)));
  return { min: o.leadMin, max };
}

/**
 * The width a split starts at when nobody has chosen one. §5.4: 296, or 340
 * when the DETAIL width that 340 would leave is at least wideAt (2200).
 */
export function defaultLeadWidth(containerWidth, o) {
  const cw = Number(containerWidth);
  if (!Number.isFinite(cw)) return o.leadDefault;
  const detailIfWide = cw - o.leadDefaultWide - DIVIDER_TRACK_PX;
  return detailIfWide >= o.wideAt ? o.leadDefaultWide : o.leadDefault;
}

/**
 * dblClickAction(event, o) → 'toggle' (hide or show the list) or 'reset'
 * (default width, list shown). Plain double-click does o.doubleClick's job;
 * ⌥-double-click does the other one.
 */
export function dblClickAction(event, o) {
  // A pane the divider may not hide only ever resets.
  if (o && o.collapsible === false) return 'reset';
  const plain = o && o.doubleClick === 'reset' ? 'reset' : 'toggle';
  if (event && event.altKey) return plain === 'reset' ? 'toggle' : 'reset';
  return plain;
}

/** clampLead(w, bounds) — integer px inside the bounds. */
export function clampLead(w, bounds) {
  const n = Math.round(Number(w));
  if (!Number.isFinite(n)) return bounds.min;
  return Math.min(bounds.max, Math.max(bounds.min, n));
}

/**
 * widthFromDrag(startWidth, dx, bounds, o) → { collapsed, width }.
 * 1:1 with the pointer: raw = start + dx. Below the collapse threshold the
 * lead is closed; between the threshold and the minimum it holds the minimum
 * (the soft edge); above it follows the pointer up to the maximum.
 * startWidth is 0 when the drag begins on a collapsed split.
 */
export function widthFromDrag(startWidth, dx, bounds, o) {
  // A trailing pane grows as its leading edge moves left.
  const signed = o && o.side === 'trailing' ? -Number(dx) : Number(dx);
  const raw = Number(startWidth) + signed;
  if (o && o.collapsible === false) {
    return { collapsed: false, width: clampLead(Number.isFinite(raw) ? raw : bounds.min, bounds) };
  }
  if (!Number.isFinite(raw) || raw < o.collapseBelow) return { collapsed: true, width: 0 };
  return { collapsed: false, width: clampLead(raw, bounds) };
}

/**
 * nextStateForKey(event, state, bounds, o) → the next { collapsed, w } or null
 * when the key is not the splitter's. `state.w` is the remembered width.
 * Arrow keys on a collapsed split: → shows it again at its remembered width,
 * ← does nothing (hiding is Enter's job, never a side effect of stepping).
 */
export function nextStateForKey(event, state, bounds, o) {
  let k = event && event.key;
  // The arrow moves the divider: on a trailing pane ← widens it.
  if (o && o.side === 'trailing' && (k === 'ArrowLeft' || k === 'ArrowRight')) {
    k = k === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
  }
  const w = clampLead(state.w, bounds);
  switch (k) {
    case 'Enter':
      if (o && o.collapsible === false) return null;
      return { collapsed: !state.collapsed, w };
    case 'ArrowLeft':
    case 'ArrowRight': {
      if (state.collapsed) return k === 'ArrowRight' ? { collapsed: false, w } : { collapsed: true, w };
      const step = event.shiftKey ? o.stepLarge : o.step;
      return { collapsed: false, w: clampLead(w + (k === 'ArrowRight' ? step : -step), bounds) };
    }
    case 'Home':
      return { collapsed: false, w: bounds.min };
    case 'End':
      return { collapsed: false, w: bounds.max };
    default:
      return null;
  }
}

/** True for ⌥⌘S (and only that chord). `code` survives ⌥ rewriting `key` to "ß". */
export function isToggleShortcut(e) {
  if (!e || !e.altKey || !e.metaKey || e.ctrlKey || e.shiftKey) return false;
  return e.code === 'KeyS' || String(e.key || '').toLowerCase() === 's';
}

// Input types whose keystrokes are text (a checkbox or a button is not).
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel', 'password', 'number',
  'date', 'datetime-local', 'month', 'time', 'week']);

/**
 * True when `el` takes typed text: a text-like <input>, a <textarea>, a
 * <select>, or anything contenteditable. ⌥⌘S does nothing there (w1ai-b
 * 2026-09-25: the verifier's probe toggled the split from inside an input).
 */
export function isTextEntryTarget(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = String((el.getAttribute && el.getAttribute('type')) || el.type || '').toLowerCase();
    return TEXT_INPUT_TYPES.has(type);
  }
  if (el.isContentEditable === true) return true;
  const ce = el.getAttribute ? el.getAttribute('contenteditable') : null;
  return ce != null && ce !== 'false';
}

// ── Persistence ─────────────────────────────────────────────────────────────

const _mirror = new Map(); // key → { w, collapsed } — survives storage failure

function _storage(env) {
  try {
    const s = (env && env.localStorage) || globalThis.localStorage;
    return s && typeof s.getItem === 'function' ? s : null;
  } catch (_) {
    return null;
  }
}

function _readAll(env) {
  const s = _storage(env);
  if (!s) return {};
  try {
    const parsed = JSON.parse(s.getItem(PANE_SPLIT_STORAGE_KEY) || 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

/** Every stored split preference, validated shape only. For export. */
export function readPaneSplitPrefs(env) {
  const all = _readAll(env);
  const out = {};
  for (const [k, v] of Object.entries(all)) {
    if (!KEY_RE.test(k) || !v || typeof v !== 'object') continue;
    const w = Number(v.w);
    out[k] = { w: Number.isFinite(w) && w > 0 ? Math.round(w) : null, collapsed: v.collapsed === true };
  }
  return out;
}

/**
 * readPaneSplitPref(o, env) → { w, collapsed, chosen }.
 * `chosen` is false when nothing valid is stored (the caller then uses the
 * default for the window it has). A stored width outside the option's range
 * is clamped into it, never trusted raw.
 */
export function readPaneSplitPref(o, env) {
  const mem = _mirror.get(o.key);
  const stored = readPaneSplitPrefs(env)[o.key];
  const src = stored || mem || null;
  const range = { min: o.leadMin, max: o.leadMax };
  if (!src) return { w: o.leadDefault, collapsed: false, chosen: false };
  const chosen = Number.isFinite(src.w) && src.w > 0;
  return {
    w: chosen ? clampLead(src.w, range) : o.leadDefault,
    collapsed: src.collapsed === true,
    chosen,
  };
}

/** writePaneSplitPref(o, { w, collapsed }, env) — merges into sa_pane_split. */
export function writePaneSplitPref(o, pref, env) {
  const w = clampLead(pref.w, { min: o.leadMin, max: o.leadMax });
  const next = { w, collapsed: pref.collapsed === true };
  _mirror.set(o.key, next);
  const s = _storage(env);
  if (!s) return next;
  try {
    const all = _readAll(env);
    all[o.key] = next;
    s.setItem(PANE_SPLIT_STORAGE_KEY, JSON.stringify(all));
  } catch (_) { /* quota or blocked storage: the mirror keeps the session */ }
  return next;
}

/** Test seam: forget the in-memory mirror. */
export function _resetPaneSplitMemory() {
  _mirror.clear();
}

// ── HTML ────────────────────────────────────────────────────────────────────

function _ariaText(o, collapsed, w) {
  return collapsed ? `${o.label} hidden` : `${o.label} ${Math.round(w)} points wide`;
}

function _cap(s) {
  return s ? capFirst(s) : s;
}

/**
 * paneSplitDividerHtml(o, { w, collapsed }) → the separator element.
 * aria-valuemin is 0 because the list can be hidden; the width range lives
 * in the valuetext and in aria-valuemax.
 */
export function paneSplitDividerHtml(o, state) {
  const collapsed = !!state.collapsed && o.collapsible !== false;
  const w = clampLead(state.w, { min: o.leadMin, max: o.leadMax });
  const leadId = o.paneId || `psplit-lead-${o.key}`;
  const valueMin = o.collapsible === false ? o.leadMin : 0;
  return `<div class="psplit__divider${o.edge ? ' psplit__divider--edge' : ''}" role="separator" tabindex="0"`
    + ` aria-orientation="vertical"`
    + ` aria-controls="${escapeHtml(leadId)}"`
    + ` aria-label="${escapeHtml(`Resize ${o.label}`)}"`
    + ` aria-valuemin="${escapeHtml(String(valueMin))}" aria-valuemax="${escapeHtml(String(o.leadMax))}"`
    + ` aria-valuenow="${escapeHtml(String(collapsed ? 0 : w))}"`
    + ` aria-valuetext="${escapeHtml(_ariaText(o, collapsed, w))}"`
    + ` data-pane-split-handle="${escapeHtml(o.key)}"`
    + `></div>`;
}

function _styleFor(o, state) {
  const w = state.collapsed ? 0 : clampLead(state.w, { min: o.leadMin, max: o.leadMax });
  return `${o.widthVar || '--wb-lead-w'}:${w}px;--psplit-lead-min:${o.leadMin}px;--psplit-detail-min:${o.detailMin}px`;
}

/**
 * paneSplitHtml({ storageKey, lead, detail, label, ...options }) → HTML.
 * `lead` and `detail` are TRUSTED HTML the caller already built (and escaped);
 * everything this function interpolates itself is escaped. The stored width
 * and collapsed state are read now, so the first paint is already right.
 */
export function paneSplitHtml(opts = {}) {
  const o = normalizeSplitOptions(opts);
  _configs.set(o.key, o);
  const pref = readPaneSplitPref(o, opts.env);
  const state = { w: pref.w, collapsed: pref.collapsed };
  const extra = opts.className ? ` ${escapeHtml(String(opts.className))}` : '';
  const leadLabel = opts.leadLabel || _cap(o.label);
  return `<div class="psplit${extra}" data-pane-split="${escapeHtml(o.key)}"`
    + ` data-collapsed="${state.collapsed ? '1' : '0'}" data-lead-w="${escapeHtml(String(state.w))}"`
    + `${pref.chosen ? ' data-chosen="1"' : ''}`
    + ` style="${escapeHtml(_styleFor(o, state))}">`
    + `<section class="psplit__pane psplit__lead" id="${escapeHtml(`psplit-lead-${o.key}`)}"`
    + ` aria-label="${escapeHtml(leadLabel)}"${state.collapsed ? ' inert aria-hidden="true"' : ''}>`
    + `${opts.lead ?? ''}</section>`
    + paneSplitDividerHtml(o, state)
    + `<section class="psplit__pane psplit__detail">${opts.detail ?? ''}</section>`
    + `</div>`;
}

/** The toolbar toggle. No tint in either state (§5.4); aria-expanded says it. */
export function paneSplitToggleHtml(opts = {}) {
  const o = normalizeSplitOptions(opts);
  const pref = readPaneSplitPref(o, opts.env);
  const verb = pref.collapsed ? 'Show' : 'Hide';
  // A plain label: escaped like every other interpolation (w1ai-b 2026-09-25;
  // raw `text` was a reproducible XSS). An icon goes in through CSS.
  const text = escapeHtml(String(opts.text ?? ''));
  return `<button type="button" class="psplit__toggle${opts.className ? ` ${escapeHtml(String(opts.className))}` : ''}"`
    + ` data-pane-split-toggle="${escapeHtml(o.key)}"`
    + ` aria-controls="${escapeHtml(`psplit-lead-${o.key}`)}"`
    + ` aria-expanded="${pref.collapsed ? 'false' : 'true'}"`
    + ` aria-label="${escapeHtml(`${verb} ${o.label}`)}"`
    + ` aria-keyshortcuts="Alt+Meta+S"`
    + ` title="${escapeHtml(`${verb} ${o.label} (⌥⌘S)`)}">${text}</button>`;
}

/**
 * paneEdgeParts({ storageKey, label, min, max, default, side, widthVar,
 *                 paneId, detailMin }) → { options, width, attrs, divider }
 *
 * A single pane resized from one edge (see the header), for a view that
 * renders the pane as a string: put `attrs` on the pane's own element and
 * `divider` as its first child. The stored width is read now, so the first
 * paint is right. `collapsible` is always false here (a one-edge pane is
 * opened and closed by its owner, not by its divider).
 */
export function paneEdgeParts(opts = {}) {
  const o = normalizeSplitOptions({ ...opts, collapsible: false, edge: true });
  _configs.set(o.key, o);
  const pref = readPaneSplitPref(o, opts.env);
  const state = { w: pref.w, collapsed: false };
  const attrs = ` data-pane-split="${escapeHtml(o.key)}" data-collapsed="0"`
    + ` data-lead-w="${escapeHtml(String(state.w))}"${pref.chosen ? ' data-chosen="1"' : ''}`
    + ` style="${escapeHtml(`${o.widthVar}:${state.w}px`)}"`;
  return { options: o, width: state.w, attrs, divider: paneSplitDividerHtml(o, state) };
}

// ── DOM layer ───────────────────────────────────────────────────────────────

const _configs = new Map(); // key → options (from paneSplitHtml or mount)
const _mounted = new Map(); // key → { o, env } for mounted splits (insertion order = mount order)
let _lastKey = null;
let _drag = null;           // { key, pointerId, startX, startW, wasCollapsed, rememberW, moved }
let _listening = null;      // the document the listeners are on
let _pinned = false;        // listenPaneSplits() asked for the listeners to stay

function _doc(env) {
  return (env && env.document) || globalThis.document || null;
}

function _containerFor(key, doc) {
  if (!doc || !key) return null;
  try {
    return doc.querySelector(`[data-pane-split="${String(key).replace(/["\\]/g, '')}"]`);
  } catch (_) {
    return null;
  }
}

function _childPane(container, cls) {
  for (const el of container.children || []) {
    if (el.classList && el.classList.contains(cls)) return el;
  }
  return null;
}

function _divider(container) {
  return _childPane(container, 'psplit__divider');
}

function _containerWidth(container) {
  const r = container && container.getBoundingClientRect ? container.getBoundingClientRect() : null;
  return r && r.width ? r.width : 0;
}

// The width range for a live container. A one-edge pane is measured against
// its parent row: the rest of the row keeps `detailMin`.
function _boundsFor(container, o) {
  if (o.edge) return leadBounds(_containerWidth(container.parentElement), o);
  return leadBounds(_containerWidth(container), o);
}

function _state(container, o) {
  const w = Number(container.getAttribute('data-lead-w'));
  return {
    w: Number.isFinite(w) && w > 0 ? w : o.leadDefault,
    collapsed: container.getAttribute('data-collapsed') === '1',
  };
}

function _reducedMotion(env) {
  const doc = _doc(env);
  const root = doc && doc.documentElement;
  if (root && root.getAttribute && root.getAttribute('data-motion') === 'instant') return true;
  const w = (env && env.window) || globalThis;
  try {
    if (typeof w.matchMedia === 'function' && w.matchMedia('(prefers-reduced-motion: reduce)').matches) return true;
  } catch (_) { /* unreadable query: allow motion */ }
  return false;
}

function _syncToggles(o, doc, collapsed) {
  if (!doc) return;
  let toggles = [];
  try { toggles = doc.querySelectorAll(`[data-pane-split-toggle="${o.key}"]`); } catch (_) { toggles = []; }
  for (const t of toggles) {
    t.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    t.setAttribute('aria-label', `${collapsed ? 'Show' : 'Hide'} ${o.label}`);
    t.setAttribute('title', `${collapsed ? 'Show' : 'Hide'} ${o.label} (⌥⌘S)`);
  }
}

/**
 * PERFORMANCE CONTRACT FOR CONSUMERS (§2.7, BRIEF-COMMON "animate transform /
 * opacity"). §3.2 requires an animated hide/show, and the only honest way to
 * give the detail pane the freed width is to move the grid track, so the
 * detail re-lays out for the 480ms of a hide/show. What tweens is the
 * NON-inheriting --psplit-track (08-workbench.css), so only the container
 * restyles per frame. Measured 2026-09-25 (w1ai-b, release-like detail, DPR
 * 2, 1728 and 2560): ≈2.6 ms layout + ≈0.4 ms style per frame, p95 = one
 * refresh, 0 frames over 25 ms — cheap enough that no transform overlay is
 * needed.
 * While that runs the container carries `data-animating="1"`. A screen whose
 * detail holds charts must NOT redraw them from a ResizeObserver while
 * `container.dataset.animating === '1'`; it redraws once on the
 * `psplit:settle` event ({ detail: { key, collapsed } }, bubbles) that fires
 * when the track stops. Drags are 1:1 and do not animate; debounce those to
 * a frame as usual.
 */
function _emitSettle(container, o, collapsed) {
  try {
    const view = container.ownerDocument && container.ownerDocument.defaultView;
    const Ctor = (view && view.CustomEvent) || (typeof CustomEvent === 'function' ? CustomEvent : null);
    if (!Ctor) return;
    container.dispatchEvent(new Ctor('psplit:settle', { bubbles: true, detail: { key: o.key, collapsed: !!collapsed } }));
  } catch (_) { /* a missing event constructor never breaks the split */ }
}

/**
 * Write one state to the live container. `animate` arms the smooth-spring
 * transition for a collapse or an expand only; drags and key steps never
 * animate.
 */
function _apply(container, o, next, { animate = false, persist = true, env } = {}) {
  const doc = _doc(env);
  const prev = _state(container, o);
  const bounds = _boundsFor(container, o);
  const w = clampLead(next.w, { min: o.leadMin, max: o.leadMax });
  const collapsed = !!next.collapsed && o.collapsible !== false;
  const lead = _childPane(container, 'psplit__lead');
  const divider = _divider(container);

  const toggling = prev.collapsed !== collapsed;
  const shouldAnimate = animate && toggling && !_reducedMotion(env);

  if (shouldAnimate) {
    // Hold the lead's content at its open width while the track moves, so
    // it clips instead of re-wrapping every frame.
    const hold = Math.min(clampLead(w, bounds), bounds.max);
    container.style.setProperty('--psplit-lead-hold', `${hold}px`);
    container.setAttribute('data-animating', '1');
    const token = {};
    container.__psplitAnim = token;
    const settle = () => {
      if (container.__psplitAnim !== token) return;
      container.__psplitAnim = null;
      container.removeAttribute('data-animating');
      container.style.removeProperty('--psplit-lead-hold');
      // One signal per hide/show, after the track has stopped moving.
      _emitSettle(container, o, collapsed);
    };
    const onEnd = (e) => {
      if (e && e.target !== container) return;
      container.removeEventListener('transitionend', onEnd);
      settle();
    };
    container.addEventListener('transitionend', onEnd);
    setTimeout(() => { container.removeEventListener('transitionend', onEnd); settle(); }, SETTLE_FALLBACK_MS);
  } else if (container.getAttribute('data-animating') === '1') {
    container.__psplitAnim = null;
    container.removeAttribute('data-animating');
    container.style.removeProperty('--psplit-lead-hold');
  }

  if (collapsed && lead && doc && lead.contains && lead.contains(doc.activeElement) && divider) {
    // Focus must not stay inside a pane that is leaving.
    divider.focus({ preventScroll: true });
  }

  container.setAttribute('data-lead-w', String(w));
  container.setAttribute('data-collapsed', collapsed ? '1' : '0');
  container.style.setProperty(o.widthVar || '--wb-lead-w', `${collapsed ? 0 : w}px`);
  if (lead) {
    if (collapsed) {
      lead.setAttribute('inert', '');
      lead.setAttribute('aria-hidden', 'true');
    } else {
      lead.removeAttribute('inert');
      lead.removeAttribute('aria-hidden');
    }
  }
  if (divider) {
    const shown = collapsed ? 0 : Math.min(w, bounds.max);
    divider.setAttribute('aria-valuenow', String(shown));
    divider.setAttribute('aria-valuetext', _ariaText(o, collapsed, shown));
  }
  _syncToggles(o, doc, collapsed);
  if (persist) {
    container.setAttribute('data-chosen', '1');
    writePaneSplitPref(o, { w, collapsed }, env);
  }
}

function _optsFor(key) {
  return (_mounted.get(key) && _mounted.get(key).o) || _configs.get(key) || null;
}

function _envFor(key) {
  return (_mounted.get(key) && _mounted.get(key).env) || undefined;
}

// ── Delegated listeners ─────────────────────────────────────────────────────

function _handleOf(target) {
  return target && target.closest ? target.closest('[data-pane-split-handle]') : null;
}

function _onPointerDown(e) {
  if (e.button !== 0) return;
  const handle = _handleOf(e.target);
  if (!handle) return;
  const container = handle.parentElement;
  const key = handle.getAttribute('data-pane-split-handle');
  const o = _optsFor(key);
  if (!o || !container) return;
  e.preventDefault(); // no text selection, no focus steal from a drag
  // A pointer gesture never shows the keyboard ring (macOS draws none for a
  // mouse drag): drop focus the divider may still hold from the keyboard.
  const doc = handle.ownerDocument;
  if (doc && doc.activeElement === handle && typeof handle.blur === 'function') handle.blur();
  const st = _state(container, o);
  // A one-edge pane IS the container; a split measures its lead.
  const lead = o.edge ? container : _childPane(container, 'psplit__lead');
  const measured = lead && lead.getBoundingClientRect ? Math.round(lead.getBoundingClientRect().width) : st.w;
  _drag = {
    key,
    pointerId: e.pointerId,
    startX: e.clientX,
    startW: st.collapsed ? 0 : measured,
    rememberW: st.w,
    wasCollapsed: st.collapsed,
    moved: false,
    handle,
  };
  try { handle.setPointerCapture(e.pointerId); } catch (_) { /* synthetic events */ }
  container.setAttribute('data-dragging', '1');
  _lastKey = key;
}

function _onPointerMove(e) {
  if (!_drag || e.pointerId !== _drag.pointerId) return;
  const o = _optsFor(_drag.key);
  const container = _drag.handle.parentElement;
  if (!o || !container) return;
  const dx = e.clientX - _drag.startX;
  if (!_drag.moved && Math.abs(dx) < 1) return;
  _drag.moved = true;
  const bounds = _boundsFor(container, o);
  const r = widthFromDrag(_drag.startW, dx, bounds, o);
  // 1:1 — written straight to the live node, never through a transition.
  _apply(container, o, { collapsed: r.collapsed, w: r.collapsed ? _drag.rememberW : r.width }, {
    persist: false, env: _envFor(_drag.key),
  });
}

function _endDrag(e, commit) {
  if (!_drag || (e && e.pointerId !== _drag.pointerId)) return;
  const d = _drag;
  _drag = null;
  const container = d.handle.parentElement;
  const o = _optsFor(d.key);
  try { d.handle.releasePointerCapture(d.pointerId); } catch (_) { /* already released */ }
  if (!container || !o) return;
  container.removeAttribute('data-dragging');
  if (!d.moved) return;
  const st = _state(container, o);
  if (commit) {
    _apply(container, o, st, { env: _envFor(d.key) });
  } else {
    _apply(container, o, { collapsed: d.wasCollapsed, w: d.rememberW }, { persist: false, env: _envFor(d.key) });
  }
}

function _onPointerUp(e) { _endDrag(e, true); }
function _onPointerCancel(e) { _endDrag(e, false); }

function _onDblClick(e) {
  const handle = _handleOf(e.target);
  if (!handle) return;
  const key = handle.getAttribute('data-pane-split-handle');
  const o = _optsFor(key);
  const container = handle.parentElement;
  if (!o || !container) return;
  e.preventDefault();
  _lastKey = key;
  if (dblClickAction(e, o) === 'reset') {
    const w = o.edge ? o.leadDefault : defaultLeadWidth(_containerWidth(container), o);
    _apply(container, o, { collapsed: false, w }, { animate: true, env: _envFor(key) });
    return;
  }
  const st = _state(container, o);
  _apply(container, o, { collapsed: !st.collapsed, w: st.w }, { animate: true, env: _envFor(key) });
}

function _onKeyDown(e) {
  if (isToggleShortcut(e)) {
    const doc = _doc(_envFor(_lastKey));
    const active = doc && doc.activeElement;
    // Typing belongs to the field: never hide the list from inside one.
    if (isTextEntryTarget(e.target) || isTextEntryTarget(active)) return;
    // Only a split whose list can be hidden answers ⌥⌘S (a one-edge pane,
    // e.g. the Journal dock, is opened and closed by its owner).
    const hideable = (k) => { const o = k && _optsFor(k); return !!(o && o.collapsible !== false); };
    const within = active && active.closest ? active.closest('[data-pane-split]') : null;
    let key = within ? within.getAttribute('data-pane-split') : null;
    if (!hideable(key)) key = (hideable(_lastKey) && _containerFor(_lastKey, doc)) ? _lastKey : null;
    if (!key) {
      for (const k of Array.from(_mounted.keys()).reverse()) {
        if (hideable(k) && _containerFor(k, doc)) { key = k; break; }
      }
    }
    if (!key) return;
    e.preventDefault();
    togglePaneSplit(key);
    return;
  }
  const handle = _handleOf(e.target);
  if (!handle || e.target !== handle) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const key = handle.getAttribute('data-pane-split-handle');
  const o = _optsFor(key);
  const container = handle.parentElement;
  if (!o || !container) return;
  const bounds = _boundsFor(container, o);
  const st = _state(container, o);
  const next = nextStateForKey(e, st, bounds, o);
  if (!next) return;
  e.preventDefault();
  _lastKey = key;
  _apply(container, o, next, { animate: next.collapsed !== st.collapsed, env: _envFor(key) });
}

function _onClick(e) {
  const t = e.target && e.target.closest ? e.target.closest('[data-pane-split-toggle]') : null;
  if (!t) return;
  const key = t.getAttribute('data-pane-split-toggle');
  if (!_optsFor(key)) return;
  e.preventDefault();
  togglePaneSplit(key);
}

function _listen(doc) {
  if (!doc || _listening === doc) return;
  if (_listening) _unlisten();
  doc.addEventListener('pointerdown', _onPointerDown, true);
  doc.addEventListener('pointermove', _onPointerMove, true);
  doc.addEventListener('pointerup', _onPointerUp, true);
  doc.addEventListener('pointercancel', _onPointerCancel, true);
  doc.addEventListener('dblclick', _onDblClick, true);
  doc.addEventListener('keydown', _onKeyDown, true);
  doc.addEventListener('click', _onClick, true);
  _listening = doc;
}

function _unlisten() {
  const doc = _listening;
  if (!doc) return;
  doc.removeEventListener('pointerdown', _onPointerDown, true);
  doc.removeEventListener('pointermove', _onPointerMove, true);
  doc.removeEventListener('pointerup', _onPointerUp, true);
  doc.removeEventListener('pointercancel', _onPointerCancel, true);
  doc.removeEventListener('dblclick', _onDblClick, true);
  doc.removeEventListener('keydown', _onKeyDown, true);
  doc.removeEventListener('click', _onClick, true);
  _listening = null;
}

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * listenPaneSplits(doc?) — install the delegated listeners without a mount,
 * for panes rendered as strings (paneEdgeParts). Idempotent; the listeners
 * then stay when the last mounted split is destroyed.
 */
export function listenPaneSplits(doc) {
  const d = doc || _doc();
  if (!d || typeof d.addEventListener !== 'function') return false;
  _pinned = true;
  _listen(d);
  return true;
}

/** Hide or show the list of split `key`. Animated unless motion is reduced. */
export function togglePaneSplit(key, { animate = true } = {}) {
  const o = _optsFor(key);
  const env = _envFor(key);
  const container = o && _containerFor(key, _doc(env));
  if (!o || !container || o.collapsible === false) return false;
  const st = _state(container, o);
  _lastKey = key;
  _apply(container, o, { collapsed: !st.collapsed, w: st.w }, { animate, env });
  return true;
}

/**
 * mountPaneSplit(container, { panes, min, max, storageKey, label, ... })
 *   → controller { key, width, isCollapsed, setWidth, collapse, expand,
 *                  toggle, reset, sync, destroy }
 *
 * `container` is the element that holds the two panes. When it came from
 * paneSplitHtml() it already has everything; otherwise mount adopts it:
 * `panes` is [lead, detail] (elements or selectors inside the container; by
 * default its first and last element children), the lead and detail get
 * their classes, and a divider is inserted between them. Idempotent: call it
 * after every render. The controller resolves the live container by key, so
 * it keeps working across re-renders.
 */
export function mountPaneSplit(container, opts = {}) {
  if (!container || typeof container.setAttribute !== 'function') {
    throw new TypeError('pane-split: mountPaneSplit needs a container element');
  }
  const o = normalizeSplitOptions(opts);
  const env = opts.env;
  const doc = _doc(env) || container.ownerDocument;
  _configs.set(o.key, o);
  _mounted.delete(o.key);
  _mounted.set(o.key, { o, env });
  _lastKey = o.key;

  const pick = (p, fallback) => {
    if (!p) return fallback;
    if (typeof p === 'string') { try { return container.querySelector(p); } catch (_) { return null; } }
    return p;
  };
  const kids = Array.from(container.children || []).filter((el) => !el.classList.contains('psplit__divider'));
  const panes = Array.isArray(opts.panes) ? opts.panes : [];
  const lead = pick(panes[0], _childPane(container, 'psplit__lead') || kids[0] || null);
  const detail = pick(panes[1], _childPane(container, 'psplit__detail') || kids[kids.length - 1] || null);
  if (!lead || !detail || lead === detail) {
    throw new TypeError('pane-split: the container needs a lead pane and a detail pane');
  }

  container.classList.add('psplit');
  container.setAttribute('data-pane-split', o.key);
  lead.classList.add('psplit__pane', 'psplit__lead');
  detail.classList.add('psplit__pane', 'psplit__detail');
  if (!lead.id) lead.id = `psplit-lead-${o.key}`;
  container.style.setProperty('--psplit-lead-min', `${o.leadMin}px`);
  container.style.setProperty('--psplit-detail-min', `${o.detailMin}px`);

  const pref = readPaneSplitPref(o, env);
  if (!_divider(container)) {
    lead.insertAdjacentHTML('afterend', paneSplitDividerHtml(o, pref));
  }
  const divider = _divider(container);
  if (divider && lead.id) divider.setAttribute('aria-controls', lead.id);

  // A split nobody has sized takes the default for the width it has now;
  // one that was sized keeps the chosen width. Nothing is written to storage
  // until the person acts.
  const alreadySized = container.hasAttribute('data-lead-w');
  if (!alreadySized || !pref.chosen) {
    const w = pref.chosen ? pref.w : defaultLeadWidth(_containerWidth(container), o);
    _apply(container, o, { collapsed: pref.collapsed, w }, { persist: false, env });
  } else {
    _apply(container, o, _state(container, o), { persist: false, env });
  }
  _listen(doc);

  const live = () => _containerFor(o.key, doc);
  const act = (fn) => { const c = live(); if (c) fn(c); return !!c; };
  return Object.freeze({
    key: o.key,
    options: o,
    width() { const c = live(); return c ? _state(c, o).w : null; },
    isCollapsed() { const c = live(); return c ? _state(c, o).collapsed : null; },
    setWidth(w) { return act((c) => _apply(c, o, { collapsed: false, w }, { env })); },
    collapse({ animate = true } = {}) {
      return act((c) => _apply(c, o, { collapsed: true, w: _state(c, o).w }, { animate, env }));
    },
    expand({ animate = true } = {}) {
      return act((c) => _apply(c, o, { collapsed: false, w: _state(c, o).w }, { animate, env }));
    },
    toggle({ animate = true } = {}) { return togglePaneSplit(o.key, { animate }); },
    reset({ animate = true } = {}) {
      return act((c) => _apply(c, o, { collapsed: false, w: defaultLeadWidth(_containerWidth(c), o) }, { animate, env }));
    },
    // Re-applies the live state after a layout change (window resize, the app
    // sidebar opening). A split nobody has sized re-picks its default for the
    // width it has now (§5.4: 340 only at a ≥2200 detail), so the default
    // follows the sidebar; a chosen width is never overwritten.
    sync() {
      return act((c) => {
        const st = _state(c, o);
        const chosen = c.getAttribute('data-chosen') === '1' || readPaneSplitPref(o, env).chosen;
        const w = chosen ? st.w : defaultLeadWidth(_containerWidth(c), o);
        _apply(c, o, { collapsed: st.collapsed, w }, { persist: false, env });
      });
    },
    destroy() {
      _mounted.delete(o.key);
      if (_lastKey === o.key) _lastKey = null;
      if (_mounted.size === 0 && !_pinned) _unlisten();
    },
  });
}
