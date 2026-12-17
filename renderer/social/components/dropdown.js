// components/dropdown.js — custom dropdown engine.
//
// Produces an .sa-select-wrap.sa-dd-wrap that contains:
//   1. A visually-hidden real <select> (.sa-select-hidden) carrying the same
//      data-action, options, and selected state that the old native select had.
//      This is the event/value carrier: existing document-level 'change'
//      delegation in app.js fires on it unchanged; all handlers read
//      `target.value` / `target.options[target.selectedIndex]` from it.
//   2. A visible button (.sa-dd-btn) + drop panel (.sa-dd-menu) that mirror
//      the UI without modifying how any handler sees the event.
//
// The JS engine attaches once at document level (guarded by a flag so multiple
// imports in tests don't double-register). It manages:
//   - click-to-toggle
//   - outside-click + Esc close
//   - keyboard navigation (Enter/Space open, ArrowUp/Down navigate, Home/End,
//     Tab close, Enter/Space commit selection)
//   - single-open invariant (opening one closes any other)
//   - focus return to trigger button on close
//   - ARIA combobox/listbox roles + aria-expanded + aria-activedescendant
//   - BODY PORTAL: while open, the .sa-dd-menu element is moved to
//     document.body as position:fixed (positioned from the trigger's rect,
//     flipping above when there's no room below) so overflow:hidden ancestors
//     (.card) can never clip it; it is returned to the wrap — or destroyed if
//     the wrap left the DOM — on close. Any ancestor scroll or window resize
//     closes the menu.
//
// Pure string output; no DOM in this module (Node-importable for tests).
//
// ── U-11 (overnight renderer port) — THE SHARED ANCHORED GLASS MENU ─────────
//
// The approval register's W8 asks for "one shared, Apple-style anchored glass
// menu component that replaces every native <select> and every ad-hoc dropdown
// in the product". The port map's U-11 entry records — and this file confirms —
// that the placement/flip/clamp/focus/keyboard CORE of that component already
// exists here. So W8 lands as a RE-SKIN, not a rebuild. What U-11 added:
//
//   1. Z3 OVERLAY GLASS, applied at PORTAL TIME, not in the string.
//      The open menu is skinned `.pop .lg .lg--overlay`, its children are moved
//      into a `.lg__content` layer, and components/glass.js mounts the seven
//      layers + the displacement filter. It is applied at portal time for two
//      reasons, and both are load-bearing:
//        · the register's hardest constraint on this component is that the menu
//          is "a SIBLING of its anchor group, NEVER a child of a `.lg`" — the
//          Backdrop Root trap (S4). The body portal is exactly that guarantee,
//          mechanically: while glassed, the menu's parent is <body>. A CLOSED
//          menu is parked back inside its wrap, where it could easily acquire a
//          `.lg` ancestor once W1 screens carry glass cards — so it is
//          deliberately UN-skinned there.
//        · the string contract is pinned by tests (`class="sa-dd-menu"` exact),
//          and the layer divs are engine-owned DOM anyway.
//   2. MATERIALIZE-IN: feDisplacementMap@scale ramps 0 → target over ~220 ms,
//      gated behind prefers-reduced-motion: no-preference.
//   3. A RESERVED CHECKMARK GUTTER (12-dropdown.css — every row reserves it, so
//      labels align whether or not anything is selected) + `aria-current` on the
//      selected row.
//   4. MULTI-SELECT rows: `role="menuitemcheckbox"` + `aria-checked`, a real
//      roving tabindex, and a menu that stays open across toggles.
//   5. DISABLED ROWS CARRY THEIR REASON and never vanish.
//   6. Real `aria-activedescendant`: rows had no `id` at all, so the attribute
//      the engine has always written resolved to the empty string.
//
// Everything the tests pin about the STRING output is unchanged: wrapper
// classes, the hidden <select> carrier, the combobox trigger, `role="option"` +
// `aria-selected` rows, the `.sa-dd-menu` class, escaping.
//
// ── 1.9 Plan B, Task 11 (K5, A11Y-02; ruling R69) ──────────────────────────
//
//   · THE SELECT-ONLY COMBOBOX (ARIA Authoring Practices). A single-select
//     trigger always carries `aria-activedescendant`: empty while closed; the
//     engine points it at the active option as Down, Up, Home, End and the
//     search filter move it, and empties it on close. A searchable list moves
//     focus into its search box, so the engine also gives that box
//     `aria-controls` (the list) and the same `aria-activedescendant` while
//     open: the element with focus is the one that names the active option.
//     There is no typeahead. A multi-select stays a menu button (focus really
//     moves onto its rows), so it carries no aria-activedescendant.
//   · AN OPEN LIST IS A LAYER. Every list the engine opens is a non-modal
//     layer on the one focus stack (core/focus-layers.js), so inside a sheet
//     or a modal one Escape closes the list only. The stack's Escape calls the
//     engine's own close, and every close path (pick, outside click, Tab,
//     Escape, another list opening, a viewport change, a re-render) pops the
//     layer. The ENGINE returns focus, never the stack (each pop passes
//     restoreFocus: false): only the engine knows when focus must NOT go back
//     to the trigger (Tab, another list opening, a viewport change).
//   · ENGINE HOOKS. A wrap marked `data-dd-look="kit"` (emitted only by the
//     kit's combobox(), components/kit/menu.js; never by selectWidget) keeps
//     its own look: the open list is not skinned as glass and not driven by
//     materialize.js. It opens on its own CSS entrance (13-kit-menu.css), with
//     `data-dd-side` (below | above) and `data-dd-align` (start | end) written
//     for its transform origin, and closes with `.is-closing`: it is returned
//     to its wrap on `animationend`, on a fallback of one speed (--dur, read
//     from the list), or at once when no animation runs (Instant, the Reduce
//     Motion kill layer, no DOM). Reopening it mid-close turns it around.
//     Every other widget is unchanged.

import { escapeHtml } from '../lib.js';
import { initGlass, mountGlass, glassScan, glassSettle } from './glass.js';
// DESIGN-1.6 §3.2 (u17 handover): menus materialise — grow from the trigger on
// the snappy spring, close on a 150ms opacity-led fade, interruptible; Reduce
// Motion fades; Instant cuts.
import { materializeOpen, materializeClose, interrupt as materializeInterrupt } from './materialize.js';
import { pushLayer, popLayer } from '../core/focus-layers.js';

// ── HTML builder ────────────────────────────────────────────────────────────

// D-40 → S5-FIX-1 (live-qa #2): the trigger button's id used to be
// `sa-ddbtn-<action>-<N>` where N came from an ever-incrementing counter.
// That made the id (and therefore scroll-keeper's #id-first stableSelectorFor
// match — see core/scroll-keeper.js:180) depend on RENDER ORDER, not on what
// the dropdown actually IS. Any re-render that changed how many dropdowns had
// been constructed before this one (a list growing/shrinking, a conditional
// section appearing) shifted the counter, so the "same" dropdown got a
// different id on the next render and restoreFocus's `d.querySelector(old-id)`
// silently found nothing — focus death after every re-render, app-wide.
//
// Fix at the source: derive the id PURELY from the action + the same house
// discriminator attributes the id needs to stay unique across sibling
// instances of one action (persona-assign-platform per platform row,
// compare-pick-hashtag's A/B slots, export-set-section-opt per section) —
// see _deriveIdBase below. No counter, no render-order input of any kind:
// two calls with identical (action, dataAttrs) always produce the identical
// id, whether they happen on render 1 or render 100, with any number of
// OTHER dropdowns constructed in between. That is what makes scroll-keeper's
// id-based restore work again without any change on its side.
//
// A caller that renders two sibling dropdowns sharing the exact same action
// AND every dataAttrs value (no discriminator at all) will get a duplicate
// id — that is an authoring bug (HTML ids must be document-unique) that
// predates and is independent of this fix; every real call site in the app
// today already discriminates repeated actions via dataAttrs (verified: none
// collide), so this is not a live regression, just a known non-goal.
//
// _instanceCounter is retained ONLY so _resetInstanceCounterForTesting (a
// public export other tests may still call) keeps working; it no longer
// contributes to the id in any code path.
let _instanceCounter = 0;

function _attrsFromObject(dataAttrs) {
  if (!dataAttrs || typeof dataAttrs !== 'object') return '';
  return Object.entries(dataAttrs)
    .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v == null ? '' : String(v))}"`)
    .join('');
}

// Deterministic slug: action + sorted dataAttrs entries, so id derivation
// never depends on object key order or render sequence — only on the actual
// action/discriminator values the caller passed.
function _deriveIdBase(action, dataAttrs) {
  const safeAction = String(action || '').replace(/[^a-z0-9]/gi, '-');
  const entries = dataAttrs && typeof dataAttrs === 'object' ? Object.entries(dataAttrs) : [];
  const sorted = entries
    .filter(([, v]) => v != null && v !== '')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const discriminator = sorted
    .map(([k, v]) => `${k}-${v}`.replace(/[^a-z0-9]/gi, '-'))
    .join('_');
  return discriminator ? `${safeAction}--${discriminator}` : safeAction;
}

/**
 * Render a custom dropdown widget.
 *
 * @param {string}  action    — data-action value for the hidden <select>
 * @param {Array}   options   — [{ value, label, disabled, reason }]
 *   disabled {boolean} — U-11/W8 clause 5: a disabled row NEVER vanishes.
 *   reason   {string}  — why it is disabled. Rendered next to the label and
 *                        carried on `title`, because "an empty control that
 *                        says why is a fact and a missing control is a guess".
 * @param {*}       current   — currently-selected value. In `multiple` mode an
 *                              array (or comma string) of selected values.
 * @param {object}  opts
 *   ariaLabel    {string}   — aria-label for the trigger button
 *   dataAttrs    {object}   — extra data-* attrs on the hidden <select>
 *   size         {string}   — 'sm' shrinks the control
 *   disabled     {boolean}  — renders the control disabled
 *   searchable   {boolean}  — type-to-filter box pinned at the menu top
 *   multiple     {boolean}  — U-11/W8 clause 2: multi-select. Rows become
 *                             role="menuitemcheckbox" + aria-checked, the menu
 *                             becomes role="menu" with a real roving tabindex,
 *                             and a toggle does NOT close the menu.
 *   triggerLabel {string}   — explicit trigger text (multi-select summaries
 *                             like "All" / "3 accounts" are a caller's fact
 *                             about its own data, never this component's guess)
 */
export function selectWidget(action, options, current, {
  ariaLabel = '',
  dataAttrs,
  size,
  disabled = false,
  searchable = false,
  multiple = false,
  triggerLabel = null,
} = {}) {
  const safeAction = escapeHtml(action);

  const wrapClasses = ['sa-select-wrap', 'sa-dd-wrap'];
  if (size === 'sm') wrapClasses.push('sm');
  if (size === 'nav') wrapClasses.push('sa-dd-nav');
  if (multiple) wrapClasses.push('sa-dd-multi');
  if (disabled) wrapClasses.push('sa-dd-disabled');
  const wrapCls = wrapClasses.join(' ');

  const normalised = (options || []).map((opt) => ({
    value: opt.value == null ? '' : String(opt.value),
    label: opt.label == null ? '' : String(opt.label),
    disabled: !!(opt && opt.disabled),
    reason: opt && opt.reason != null ? String(opt.reason) : '',
  }));

  // Single-select: one current value. Multi-select: a set of them.
  const cur = current == null ? '' : String(current);
  const curSet = multiple
    ? new Set(
      (Array.isArray(current)
        ? current
        : (current == null || current === '' ? [] : String(current).split(',')))
        .map((v) => (v == null ? '' : String(v))),
    )
    : null;
  const isOn = (opt) => (multiple ? curSet.has(opt.value) : opt.value === cur);

  let displayLabel;
  if (triggerLabel != null) {
    displayLabel = String(triggerLabel);
  } else if (multiple) {
    // No invented summary: the labels the caller actually marked selected.
    displayLabel = normalised.filter(isOn).map((o) => o.label).join(', ');
  } else {
    const selectedOpt = normalised.find((o) => o.value === cur) || normalised[0];
    displayLabel = selectedOpt ? selectedOpt.label : '';
  }

  // Hidden select options
  const hiddenOpts = normalised.map((opt) => {
    const sel = isOn(opt) ? ' selected' : '';
    const dis = opt.disabled ? ' disabled' : '';
    return `<option value="${escapeHtml(opt.value)}"${sel}${dis}>${escapeHtml(opt.label)}</option>`;
  }).join('');

  // Visible menu items
  // S5-FIX-1 (live-qa #2): deterministic id — action + discriminating
  // dataAttrs (e.g. persona-assign-platform's platform-key, compare-pick-
  // hashtag's hashtag-slot, export-set-section-opt's opt), with NO counter or
  // other render-order input. Two calls with the SAME (action, dataAttrs)
  // always produce the SAME id, however many other dropdowns were built
  // before or after them, so scroll-keeper's #id-first stableSelectorFor
  // match (core/scroll-keeper.js:180) — and therefore restoreFocus — survives
  // a re-render.
  const idBase = _deriveIdBase(action, dataAttrs);
  const listId = `sa-ddlist-${idBase}`;
  const btnId  = `sa-ddbtn-${idBase}`;

  // W8 clause 2 — the CHECKMARK GUTTER IS RESERVED IN CSS, NOT IN MARKUP.
  // `12-dropdown.css` gives EVERY `.sa-dd-item` the same leading 13px ::before
  // box and only paints the tick into it when the row is on, so labels align
  // whether or not anything is selected. Keeping it out of the markup is what
  // lets the row string stay exactly the label — no gutter span to escape, no
  // gutter span to read out to a screen reader.
  const menuItems = normalised.map((opt, idx) => {
    const on = isOn(opt);
    const itemId = `${listId}-o${idx}`;
    const stateAttr = multiple
      ? ` role="menuitemcheckbox" aria-checked="${on ? 'true' : 'false'}"`
      : ` role="option" aria-selected="${on ? 'true' : 'false'}"`;
    // W8 clause 5 — a disabled row stays, and it says why.
    const cls = `sa-dd-item${opt.disabled ? ' sa-dd-item-disabled' : ''}`;
    // aria-disabled, NOT the native `disabled` attribute: a natively disabled
    // button dispatches no pointer events at all, so its `title` never appears
    // and a click on it would fall through to the menu's own close handler. The
    // row has to stay hoverable for its reason to be readable — which is the
    // entire point of clause 5. Inertness is enforced in _selectItem instead.
    const dis = opt.disabled
      ? ` aria-disabled="true"${opt.reason ? ` title="${escapeHtml(opt.reason)}"` : ''}`
      : '';
    const body = escapeHtml(opt.label)
      + (opt.disabled && opt.reason
        ? `<span class="sa-dd-reason">${escapeHtml(opt.reason)}</span>`
        : '');
    return `<button class="${cls}"` +
      ` id="${escapeHtml(itemId)}"` +
      (on ? ` aria-current="true"` : '') +
      stateAttr +
      ` data-value="${escapeHtml(opt.value)}"` +
      ` data-idx="${idx}"` +
      ` tabindex="-1"` +
      dis +
      `>${body}</button>`;
  }).join('');

  const aria = ariaLabel ? ` aria-label="${escapeHtml(ariaLabel)}"` : '';
  const disabledAttr = disabled ? ' disabled' : '';

  return (
    `<div class="${wrapCls}" data-dd-action="${safeAction}">` +
    // Hidden state carrier
    `<select class="sa-select-hidden" data-action="${safeAction}"${multiple ? ' multiple' : ''}${aria}${_attrsFromObject(dataAttrs)}${disabledAttr} aria-hidden="true" tabindex="-1">${hiddenOpts}</select>` +
    // Visible trigger button
    `<button class="sa-dd-btn" type="button" id="${btnId}"` +
    (multiple ? ` aria-haspopup="menu"` : ` role="combobox" aria-haspopup="listbox"`) +
    ` aria-expanded="false"` +
    ` aria-controls="${listId}"` +
    (multiple ? '' : ` aria-activedescendant=""`) +
    (ariaLabel ? ` aria-label="${escapeHtml(ariaLabel)}"` : '') +
    `${disabledAttr}>` +
    `<span class="sa-dd-label">${escapeHtml(displayLabel)}</span>` +
    `<span class="sa-dd-chev" aria-hidden="true">` +
    `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="m6 9 6 6 6-6"/>` +
    `</svg>` +
    `</span>` +
    `</button>` +
    // Drop panel (+ optional type-to-filter search box pinned at the top)
    // NOTE (U-11): the Z3 glass classes (.pop .lg .lg--overlay) are NOT in this
    // string. They are added by _skinMenuAsGlass() at portal time, when the menu
    // is a child of <body> and therefore provably has no `.lg` ancestor — the
    // register's hard Backdrop-Root constraint for this component.
    `<div class="sa-dd-menu${searchable ? ' sa-dd-searchable' : ''}" id="${listId}" role="${multiple ? 'menu' : 'listbox'}"${ariaLabel ? ` aria-label="${escapeHtml(ariaLabel)}"` : ''}>` +
    (searchable
      ? `<input class="sa-dd-search" type="text" autocomplete="off" placeholder="Search…" aria-label="${escapeHtml(ariaLabel ? `Search ${ariaLabel}` : 'Search options')}">`
      : '') +
    `${menuItems}` +
    (searchable ? '<div class="sa-dd-empty" hidden>No matches</div>' : '') +
    `</div>` +
    `</div>`
  );
}

// ── Runtime engine (browser only) ──────────────────────────────────────────
// Registered once on document; guards with a module-level flag.

let _engineBound = false;
let _openWrap = null;

// Portal state: while a menu is open its .sa-dd-menu element is MOVED to
// document.body (position:fixed) so it can never be clipped by an
// overflow:hidden ancestor (.card bakes overflow:hidden in — z-index alone
// does not escape clipping). `_portal` links the detached menu back to its
// owning wrap so every helper can still resolve menu/items while open.
let _portal = null; // { wrap, menu }
// A menu mid-close: still on <body>, fading, and re-openable where it stands.
let _leaving = null; // { wrap, menu }

function _getBtn(wrap) {
  return wrap ? wrap.querySelector('.sa-dd-btn') : null;
}

function _getMenu(wrap) {
  if (!wrap) return null;
  if (_portal && _portal.wrap === wrap) return _portal.menu;
  if (_leaving && _leaving.wrap === wrap) return _leaving.menu;
  return wrap.querySelector('.sa-dd-menu');
}

function _getHiddenSelect(wrap) {
  return wrap ? wrap.querySelector('.sa-select-hidden') : null;
}

function _getItems(wrap) {
  const menu = _getMenu(wrap);
  return menu ? Array.from(menu.querySelectorAll('.sa-dd-item')) : [];
}

// Visible (non-filtered-out) items — keyboard navigation skips hidden ones,
// and skips DISABLED ones. W8 clause 5 is that a disabled row never vanishes,
// not that it is arrowable: it stays on screen carrying its reason (readable by
// pointer via `title`, and by assistive tech via aria-disabled on a rendered
// row) and is simply not a landing spot for the roving highlight.
function _getVisibleItems(wrap) {
  return _getItems(wrap).filter(
    (i) => !i.classList.contains('sa-dd-item-hidden')
      && !i.classList.contains('sa-dd-item-disabled'),
  );
}

function _isMulti(wrap) {
  return !!(wrap && wrap.classList.contains('sa-dd-multi'));
}

function _getSearch(wrap) {
  const menu = _getMenu(wrap);
  return menu ? menu.querySelector('.sa-dd-search') : null;
}

// Filter the menu items by a query (searchable dropdowns only). Items whose
// visible text does not contain the query are hidden; the highlight moves to the
// first remaining match so Enter stays sensible; a "No matches" affordance shows
// when nothing matches a non-empty query.
function _filterItems(wrap, query) {
  const q = String(query || '').trim().toLowerCase();
  let firstVisible = null;
  for (const item of _getItems(wrap)) {
    const match = !q || item.textContent.toLowerCase().includes(q);
    item.classList.toggle('sa-dd-item-hidden', !match);
    if (match && !firstVisible) firstVisible = item;
  }
  const focused = _getFocusedItem(wrap);
  if (!focused || focused.classList.contains('sa-dd-item-hidden')) {
    _focusItem(firstVisible, wrap);
  }
  const menu = _getMenu(wrap);
  const empty = menu ? menu.querySelector('.sa-dd-empty') : null;
  if (empty) empty.hidden = !!firstVisible || !q;
}

function _getFocusedItem(wrap) {
  const menu = _getMenu(wrap);
  return menu ? menu.querySelector('.sa-dd-item.sa-dd-focused') : null;
}

// U-11: rows now carry a real `id` (`<listId>-o<idx>`), so the
// aria-activedescendant the engine has always written finally RESOLVES. Before
// this it was set to '' on every move, because no row had an id to point at.
//
// Two roving models, one per ARIA pattern:
//   · single-select is a combobox → focus stays on the trigger and moves
//     virtually, via aria-activedescendant.
//   · multi-select is a menu (role="menu"/"menuitemcheckbox") → focus really
//     moves onto the row. aria-activedescendant is not valid on a plain menu
//     button, so it is not written there.
function _focusItem(item, wrap) {
  _getItems(wrap).forEach((i) => i.classList.remove('sa-dd-focused'));
  if (!item) {
    // Nothing active (a search that matches nothing): say so, do not point
    // at a hidden row.
    if (!_isMulti(wrap)) _setActive(wrap, '');
    return;
  }
  item.classList.add('sa-dd-focused');
  item.scrollIntoView({ block: 'nearest' });
  if (_isMulti(wrap)) {
    if (typeof item.focus === 'function') item.focus();
    return;
  }
  _setActive(wrap, item.id || '');
}

// Task 11: the active option, on the trigger and (searchable) on the search
// box, which is where focus is while the list is open.
function _setActive(wrap, id) {
  const btn = _getBtn(wrap);
  if (btn) btn.setAttribute('aria-activedescendant', id);
  const search = _getSearch(wrap);
  if (search) search.setAttribute('aria-activedescendant', id);
}

// R69: the kit look hook (see the header's ENGINE HOOKS).
function _isKitLook(wrap) {
  return !!(wrap && typeof wrap.getAttribute === 'function' && wrap.getAttribute('data-dd-look') === 'kit');
}

function _isDisabled(wrap) {
  const btn = _getBtn(wrap);
  return btn && (btn.disabled || wrap.classList.contains('sa-dd-disabled'));
}

// ── Portal helpers ──────────────────────────────────────────────────────────

// Close (not reposition) when any ancestor scrolls or the window resizes —
// simpler than live-tracking the trigger rect and matches native <select>
// behavior. Scrolling INSIDE the open menu (its own overflow-y) is ignored.
function _onViewportChange(e) {
  if (!_openWrap) return;
  const menu = _getMenu(_openWrap);
  if (e && e.type === 'scroll' && menu && e.target instanceof Node && menu.contains(e.target)) return;
  // R73: a scroll closes the list only when the trigger really moved. The
  // list is placed from the trigger's viewport box, so while that box is
  // where it was at open, the list still sits against it; any scroll that
  // carries the trigger changes the box and closes the list, as before.
  // (Focusing the search box fires a scroll on a scroller whose position
  // does not change; that one no longer closes the list.)
  if (e && e.type === 'scroll' && _anchorUnmoved(_openWrap)) return;
  // The anchor moved: nothing to shrink back into, so this close is a cut.
  _closeMenu(_openWrap, { returnFocus: false, instant: true });
}

let _viewportListenersOn = false;

// R73 — the trigger's viewport box when the list opened.
let _anchor = null;

// The trigger's LAYOUT box in the viewport. getBoundingClientRect() includes
// transforms, and a trigger opened with the pointer is mid-press (every
// `.sa-dd-btn:active` scales down, 26-press-family.css), so its painted box
// is a few percent small and off-centre while the click lands. The press
// scales about the centre, so the centre is kept and the untransformed size
// (offsetWidth / offsetHeight) is put back around it. Only when the trigger
// carries a transform of its own: under a scaled ancestor (a sheet mid-
// entrance) the painted box is the truth, and it is used as it is.
function _ownTransform(btn) {
  try {
    if (typeof getComputedStyle !== 'function') return false;
    const t = getComputedStyle(btn).transform;
    return !!t && t !== 'none';
  } catch (_) { return false; }
}

function _layoutRect(btn) {
  const r = btn.getBoundingClientRect();
  if (!_ownTransform(btn)) {
    return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
  }
  const w = btn.offsetWidth || r.width;
  const h = btn.offsetHeight || r.height;
  const left = r.left + (r.width - w) / 2;
  const top = r.top + (r.height - h) / 2;
  return { left, top, width: w, height: h, right: left + w, bottom: top + h };
}

function _rectOf(wrap) {
  const btn = _getBtn(wrap);
  if (!btn || typeof btn.getBoundingClientRect !== 'function') return null;
  try {
    const r = _layoutRect(btn);
    return { top: r.top, left: r.left, width: r.width, height: r.height };
  } catch (_) { return null; }
}

function _anchorUnmoved(wrap) {
  if (!_anchor || _anchor.wrap !== wrap) return false;
  const now = _rectOf(wrap);
  const was = _anchor.rect;
  if (!now || !was) return false;
  return Math.abs(now.top - was.top) < 0.5 && Math.abs(now.left - was.left) < 0.5
    && Math.abs(now.width - was.width) < 0.5 && Math.abs(now.height - was.height) < 0.5;
}

function _bindViewportListeners() {
  if (_viewportListenersOn || typeof window === 'undefined') return;
  _viewportListenersOn = true;
  // Capture phase: scroll events don't bubble, capture sees every scroller.
  window.addEventListener('scroll', _onViewportChange, true);
  window.addEventListener('resize', _onViewportChange);
}

function _unbindViewportListeners() {
  if (!_viewportListenersOn || typeof window === 'undefined') return;
  _viewportListenersOn = false;
  window.removeEventListener('scroll', _onViewportChange, true);
  window.removeEventListener('resize', _onViewportChange);
}

// Position the body-level menu from the trigger's viewport rect: below the
// trigger by default, flipped above when the menu doesn't fit below AND there
// is more room above. Available space clamps max-height (CSS caps it at
// 260px); horizontal position is clamped inside the viewport.
// U-11 / O17 — the component's geometry default is `#wsmenu`'s treatment in
// ELEVATED-APP.html:2372 (`min-width:248px`, `top:calc(100% + 10px)`), which the
// register makes the default because the exact geometry is unruled and it
// explicitly forbids inventing a new visual language for this component. The
// 4px gap and the 160px floor below were this tree's own numbers; both move onto
// the contract's. The floor is additionally clamped to the viewport so a narrow
// window can never push the menu off-screen to honour a min-width.
const MENU_GAP = 10;     // ELEVATED-APP.html: top: calc(100% + 10px)
const MENU_MIN_W = 248;  // ELEVATED-APP.html: min-width: 248px

function _positionPortaledMenu(wrap, menu) {
  const btn = _getBtn(wrap);
  if (!btn || typeof window === 'undefined') return;
  const GAP = MENU_GAP;
  const PAD = 8;   // minimum clearance from viewport edges
  const r = _layoutRect(btn);
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  menu.style.minWidth = `${Math.max(
    Math.round(r.width),
    Math.min(MENU_MIN_W, Math.max(0, vw - PAD * 2)),
  )}px`;

  const spaceBelow = vh - r.bottom - GAP - PAD;
  const spaceAbove = r.top - GAP - PAD;
  const naturalH = menu.offsetHeight;
  const openAbove = naturalH > spaceBelow && spaceAbove > spaceBelow;
  const avail = Math.max(openAbove ? spaceAbove : spaceBelow, 96);
  // The scroll host is the CONTENT LAYER when the menu is glassed. Scrolling the
  // `.lg` box itself would carry the absolutely-positioned lens with the content
  // and leave the material painted on only the first screenful — the exact trap
  // ELEVATED-APP.html calls out for #appearance.
  const host = menu.querySelector(':scope > .lg__content') || menu;
  host.style.maxHeight = `${Math.min(260, avail)}px`;
  if (host !== menu) menu.style.maxHeight = '';

  const h = menu.offsetHeight; // re-measure after the max-height clamp
  const w = menu.offsetWidth;
  const top = openAbove ? Math.max(PAD, r.top - GAP - h) : Math.round(r.bottom + GAP);
  // A193 — horizontal alignment. The unqualified left-align below is the
  // contract's own `#wsmenu` geometry (ELEVATED-APP.html:2372), correct for a
  // LEFT-anchored, wide trigger. A trigger sitting in the right half of the
  // viewport (a catalog sort control, a rail icon button) is narrower than
  // MENU_MIN_W far more often than not, and left-aligning it just lets the
  // viewport clamp win: the menu's left edge ends up dragged in from the
  // trigger's left edge while the menu's right edge overhangs the trigger,
  // so the open panel reads as visually unrelated to the control that opened
  // it. Anchor the menu's RIGHT edge to the trigger's right edge instead
  // whenever the trigger's center sits past the viewport's midpoint — this
  // mirrors the vertical open-above flip's "which side has the room" logic,
  // just for the axis it governs. The PAD/viewport clamp is unchanged and
  // still wins at either edge, so a right-anchored trigger near the LEFT
  // edge of a narrow window still can't push the menu off-screen.
  const rightAnchored = (r.left + r.width / 2) > vw / 2;
  const left = rightAnchored
    ? Math.max(PAD, Math.min(Math.round(r.right - w), vw - w - PAD))
    : Math.max(PAD, Math.min(Math.round(r.left), vw - w - PAD));
  menu.style.top = `${top}px`;
  menu.style.left = `${left}px`;
  return { openAbove, rightAnchored };
}

/* ── Z3 OVERLAY GLASS (W8 clause 4) ────────────────────────────────────────
 * Applied to the OPEN, body-portaled menu only. See the module header for why
 * portal time is the only correct moment.
 *
 * The material itself is 96-glass.css's `.lg--overlay, .pop` block: the most
 * opaque tier, its plate drawn from the reserved `--sf-overlay` ceiling and
 * lifted over the theme floor, because an overlay carries the densest small
 * text in the product. This module only puts the classes and the layers on.
 *
 * Every step is defensive: if the material cannot be mounted for any reason the
 * menu keeps its pre-existing opaque `.sa-dd-menu` surface and stays perfectly
 * usable. A dropdown must never fail to open because a decoration failed.
 *
 * A191 — THAT GUARANTEE USED TO BE A LIE. `.lg { background: transparent }`
 * (96-glass.css) always outranks `.sa-dd-menu`'s own opaque background the
 * instant GLASS_CLASSES land on the element — the transparency is not a
 * side-effect of the material rendering, it is the STRUCTURE: the host is
 * meant to stay see-through and the opacity is meant to live entirely on the
 * `.lg__plate` child mountGlass() creates. The classes used to go on, and
 * `menu.dataset.ddGlass` used to get set, BEFORE `mountGlass`/`glassScan` ran
 * — so if either threw, or silently produced no layers, the transparent host
 * classes were already committed with nothing behind them to carry the
 * opacity: exactly the "no fallback surface at all" this function's own
 * comment claims cannot happen. Now the classes are only kept if a
 * `.lg__plate` genuinely exists afterward; anything short of that rolls back
 * through the same path `_unskinMenuGlass` already uses, so the menu is left
 * exactly as if `_skinMenuAsGlass` had never been called — the pre-existing
 * opaque `.sa-dd-menu` surface, not a transparent one.
 */
const GLASS_CLASSES = ['pop', 'lg', 'lg--overlay'];
let _glassBooted = false;

function _skinMenuAsGlass(menu) {
  if (typeof document === 'undefined' || !menu || menu.dataset.ddGlass) return;
  // Set FIRST: it is both the re-entry guard against a double-skin and the
  // guard _unskinMenuGlass itself requires to run its rollback below.
  menu.dataset.ddGlass = '1';
  try {
    if (!_glassBooted) { initGlass(); _glassBooted = true; }
    // Move the menu's own children into the content layer (z7 — the only layer
    // that is not pointer-events:none).
    const content = document.createElement('div');
    content.className = 'lg__content';
    while (menu.firstChild) content.appendChild(menu.firstChild);
    menu.appendChild(content);
    menu.classList.add(...GLASS_CLASSES);
    menu.setAttribute('data-glass', '');
    mountGlass(menu);
    // The menu is laid out already (it is on <body>, not hidden), so the scan
    // can measure it and build its displacement map on this tick.
    glassScan();
    // Confirm the opaque layer that makes the transparent host safe actually
    // landed before trusting it — see the A191 note above.
    if (!menu.querySelector(':scope > .lg__plate')) throw new Error('A191: lg__plate did not mount');
  } catch (_) {
    // Material unavailable, or mounted without a plate — undo everything so
    // the menu keeps its pre-existing opaque `.sa-dd-menu` surface
    // (12-dropdown.css) instead of a transparent `.lg` host with nothing
    // behind it. Reuses _unskinMenuGlass's own teardown so there is exactly
    // one place that knows how to unwind this DOM shape.
    _unskinMenuGlass(menu);
  }
}

function _unskinMenuGlass(menu) {
  if (typeof document === 'undefined' || !menu || !menu.dataset.ddGlass) return;
  try {
    for (const layer of Array.from(menu.children)) {
      if (layer.className && String(layer.className).startsWith('lg__')
        && layer.className !== 'lg__content') layer.remove();
    }
    const content = menu.querySelector(':scope > .lg__content');
    if (content) {
      while (content.firstChild) menu.insertBefore(content.firstChild, content);
      content.style.maxHeight = '';
      content.remove();
    }
    menu.classList.remove(...GLASS_CLASSES);
    menu.removeAttribute('data-glass');
    delete menu.dataset.ddGlass;
    delete menu.dataset.lgMounted;
    delete menu.dataset.lgId;
    // The lens just left the DOM, so this pass drops the engine's record for
    // this menu and removes its generated <filter> — no leak per open/close.
    glassScan();
  } catch (_) { /* leave the menu usable no matter what */ }
}

// Move the wrap's menu to document.body and position it. No-op if already
// portaled for this wrap.
function _portalMenu(wrap) {
  // Reopened mid-close: the same menu turns around where it stands
  // (materializeOpen continues from the visible scale and opacity).
  if (_leaving && _leaving.wrap === wrap) {
    const back = _leaving;
    _leaving = null;
    _portal = back;
    if (_isKitLook(wrap)) {
      // Caught mid-fade: no second entrance (it would restart from opacity 0
      // and blink). .is-reopened holds the list still until it is parked.
      const wasClosing = back.menu.classList.contains('is-closing');
      _disarmKitLeave(back);
      _placeKitList(wrap, back.menu);
      if (wasClosing) back.menu.classList.add('is-reopened');
    } else {
      _positionPortaledMenu(wrap, back.menu);
      materializeOpen(back.menu, _getBtn(wrap));
    }
    _bindViewportListeners();
    return;
  }
  _finishLeaving();
  const menu = wrap ? wrap.querySelector('.sa-dd-menu') : null;
  if (!menu || !document.body) return;
  _portal = { wrap, menu };
  menu.classList.add('is-portaled');
  document.body.appendChild(menu);
  if (_isKitLook(wrap)) {
    // R69: no glass skin and no spring; the kit's CSS entrance runs as the
    // list lands on <body>, from the trigger's side.
    _placeKitList(wrap, menu);
    _bindViewportListeners();
    return;
  }
  // Position FIRST, then skin: the displacement map is generated from the
  // element's real box, so the min-width/max-height clamp has to be in force
  // before the material is measured or the map is stale on the first frame.
  _positionPortaledMenu(wrap, menu);
  _skinMenuAsGlass(menu);
  // Re-position once the content layer exists (the max-height clamp moves from
  // the `.lg` box onto `.lg__content`), then settle the material at the final
  // geometry and ramp the refraction in.
  _positionPortaledMenu(wrap, menu);
  try { glassSettle(); } catch (_) { /* material optional */ }
  materializeOpen(menu, _getBtn(wrap));
  _bindViewportListeners();
}

// Return the menu into its wrap (or destroy it if the wrap left the DOM — a
// render replaced #app.innerHTML while the menu lived on <body>).
function _unportalMenu() {
  if (!_portal) return;
  const p = _portal;
  _portal = null;
  _unbindViewportListeners();
  _unportal(p);
}

// A menu still fading from an earlier close is finished at once (another menu
// is opening, or the engine is reset).
function _finishLeaving() {
  const l = _leaving;
  _leaving = null;
  if (!l) return;
  _disarmKitLeave(l);
  try { materializeInterrupt(l.menu); } catch (_) { /* motion optional */ }
  _unportal(l);
}

// R69 — the kit list's placement: the engine's geometry, plus the side and
// the edge its CSS transform origin reads.
function _placeKitList(wrap, menu) {
  menu.classList.remove('is-closing');
  const g = _positionPortaledMenu(wrap, menu) || {};
  menu.setAttribute('data-dd-side', g.openAbove ? 'above' : 'below');
  menu.setAttribute('data-dd-align', g.rightAnchored ? 'end' : 'start');
}

// A CSS time ('0.12s', '120ms') in ms; NaN when unreadable.
function _ms(v) {
  const raw = String(v == null ? '' : v).split(',')[0].trim();
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return NaN;
  return /ms$/i.test(raw) ? n : n * 1000;
}

// R69 — the kit list's close: a fade (.is-closing), then back to its wrap on
// animationend, on a fallback of one speed (--dur), or at once when nothing
// animates. It can never stay on <body>.
function _leaveKit(leaving) {
  const { menu } = leaving;
  const done = () => {
    if (_leaving !== leaving) return; // reopened, or already finished
    _leaving = null;
    _disarmKitLeave(leaving);
    _unportal(leaving);
  };
  _leaving = leaving;
  // A list reopened mid-fade closes like any other: its no-entrance modifier
  // goes as the close starts, so the fade below always runs.
  menu.classList.remove('is-reopened');
  menu.classList.add('is-closing');
  let animMs = 0;
  let speedMs = NaN;
  let name = '';
  try {
    const cs = typeof getComputedStyle === 'function' ? getComputedStyle(menu) : null;
    if (cs) {
      name = String(cs.animationName || '').split(',')[0].trim();
      animMs = name && name !== 'none' ? _ms(cs.animationDuration) : 0;
      speedMs = _ms(cs.getPropertyValue('--dur'));
    }
  } catch (_) { animMs = 0; }
  if (!(animMs >= 1)) { done(); return; }
  // Only the closing animation's own end: an entrance end already queued
  // when a fast close lands must not cut the fade.
  const onEnd = (e) => { if (e && e.target === menu && e.animationName === name) done(); };
  menu.addEventListener('animationend', onEnd);
  const wait = Number.isFinite(speedMs) && speedMs >= animMs ? speedMs : animMs;
  leaving.kitLeave = { onEnd, timer: setTimeout(done, wait) };
}

function _disarmKitLeave(l) {
  if (!l || !l.kitLeave) return;
  clearTimeout(l.kitLeave.timer);
  try { l.menu.removeEventListener('animationend', l.kitLeave.onEnd); } catch (_) { /* gone */ }
  l.kitLeave = null;
  l.menu.classList.remove('is-closing');
}

// Task 11 / A2 — the open list's layer on the focus stack (one at a time:
// the engine keeps one list open).
let _layerId = null;

function _popListLayer() {
  if (_layerId == null) return;
  const id = _layerId;
  _layerId = null;
  try { popLayer(id, { restoreFocus: false }); } catch (_) { /* stack optional */ }
}

function _unportal({ wrap, menu }) {
  // Strip the material BEFORE the menu is parked back inside its wrap: a parked
  // menu can acquire a `.lg` ancestor the moment its screen carries glass cards,
  // and a `.lg` inside a `.lg` is the Backdrop Root trap the register forbids.
  _unskinMenuGlass(menu);
  menu.classList.remove('is-portaled', 'is-closing', 'is-reopened');
  menu.removeAttribute('data-dd-side');
  menu.removeAttribute('data-dd-align');
  menu.style.top = '';
  menu.style.left = '';
  menu.style.minWidth = '';
  menu.style.maxHeight = '';
  if (wrap && wrap.isConnected) {
    wrap.appendChild(menu); // back to its original slot (last child of wrap)
  } else {
    menu.remove(); // orphan guard: never leave a body-level menu behind
  }
}

function _closeMenu(wrap, opts) {
  const returnFocus = opts && opts.returnFocus === false ? false : true;
  if (!wrap) return;
  const wasOpen = wrap.classList.contains('sa-dd-open');
  if (_portal && _portal.wrap === wrap) {
    const leaving = _portal;
    _portal = null;
    _unbindViewportListeners();
    if (opts && opts.instant) {
      try { materializeInterrupt(leaving.menu); } catch (_) { /* motion optional */ }
      _unportal(leaving);
    } else if (_isKitLook(wrap)) {
      _leaveKit(leaving);
    } else {
      // §3.2: an opacity-led 150ms close; the menu leaves <body> only once it
      // has fully gone (never when a re-open interrupted it).
      _leaving = leaving;
      materializeClose(leaving.menu, _getBtn(wrap), () => {
        if (_leaving !== leaving) return;
        _leaving = null;
        _unportal(leaving);
      });
    }
  }
  wrap.classList.remove('sa-dd-open');
  if (_openWrap === wrap || wasOpen) _popListLayer();
  const btn = _getBtn(wrap);
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    if (_isMulti(wrap)) btn.removeAttribute('aria-activedescendant');
    else _setActive(wrap, '');
    if (returnFocus && btn.isConnected !== false) btn.focus();
  }
  _getItems(wrap).forEach((i) => i.classList.remove('sa-dd-focused'));
  if (_openWrap === wrap) _openWrap = null;
  if (_anchor && _anchor.wrap === wrap) _anchor = null;
  // Tell app.js a menu really closed, so a background render it deferred
  // while this menu was open can flush (mirror of the typing guard's
  // focusout flush). Only fired for a genuine open→closed transition.
  if (wasOpen) {
    try { document.dispatchEvent(new CustomEvent('sa:dd:closed')); } catch (_) { /* no DOM */ }
  }
}

function _openMenu(wrap) {
  if (!wrap || _isDisabled(wrap)) return;
  if (_openWrap && _openWrap !== wrap) _closeMenu(_openWrap, { returnFocus: false });
  _openWrap = wrap;
  wrap.classList.add('sa-dd-open');
  const btn = _getBtn(wrap);
  if (btn) btn.setAttribute('aria-expanded', 'true');
  // Searchable: reset the filter (show all) so a re-open isn't stuck on the last
  // query, then focus the search box so the user can type immediately.
  // (Reset BEFORE portaling so the menu is measured at its full height.)
  const search = _getSearch(wrap);
  if (search) { search.value = ''; _filterItems(wrap, ''); }
  // Portal the menu to <body> so overflow-hidden ancestors (.card) can't clip it.
  _portalMenu(wrap);
  _anchor = { wrap, rect: _rectOf(wrap) };
  // Task 11 / A2: the open list is a non-modal layer on the focus stack, so
  // the stack's Escape closes this list and nothing beneath it. The engine
  // returns focus itself (see the header).
  _popListLayer();
  try {
    _layerId = pushLayer({
      root: () => _getMenu(wrap),
      opener: () => _getBtn(wrap),
      modal: false,
      // A widget removed by a repaint without close-all: close the list, and
      // never focus the detached trigger.
      onClose: () => { _closeMenu(wrap, { returnFocus: !!wrap.isConnected }); },
    });
  } catch (_) { _layerId = null; }
  if (search && search.setAttribute) search.setAttribute('aria-controls', _getMenu(wrap) ? _getMenu(wrap).id : '');
  const menu = _getMenu(wrap);
  const onSel = _isMulti(wrap)
    ? '.sa-dd-item[aria-checked="true"]:not(.sa-dd-item-hidden):not(.sa-dd-item-disabled)'
    : '.sa-dd-item[aria-selected="true"]:not(.sa-dd-item-hidden):not(.sa-dd-item-disabled)';
  const sel = (menu && menu.querySelector(onSel)) || _getVisibleItems(wrap)[0];
  if (sel) _focusItem(sel, wrap);
  if (search) search.focus();
}

function _selectItem(item, wrap) {
  // W8 clause 5: a disabled row is rendered, and inert. Its reason is its point.
  if (!item || !wrap || item.classList.contains('sa-dd-item-disabled')) return;
  const value = item.dataset.value;
  const multi = _isMulti(wrap);

  const hiddenSel = _getHiddenSelect(wrap);
  if (hiddenSel) {
    for (let i = 0; i < hiddenSel.options.length; i++) {
      const o = hiddenSel.options[i];
      if (multi) {
        if (o.value === value) o.selected = !o.selected;
      } else if (o.value === value) {
        hiddenSel.selectedIndex = i;
        break;
      }
    }
  }

  if (multi) {
    // Multi-select TOGGLES and STAYS OPEN — picking a second account without
    // reopening the menu is the whole point of the pattern.
    const on = item.getAttribute('aria-checked') !== 'true';
    item.setAttribute('aria-checked', on ? 'true' : 'false');
    if (on) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
    const lblEl = wrap.querySelector('.sa-dd-label');
    if (lblEl && hiddenSel) {
      lblEl.textContent = Array.from(hiddenSel.options)
        .filter((o) => o.selected).map((o) => o.text).join(', ');
    }
    if (hiddenSel) {
      hiddenSel.dispatchEvent(new Event('change', { bubbles: true, cancelable: false }));
    }
    return;
  }

  const lblEl = wrap.querySelector('.sa-dd-label');
  if (lblEl) lblEl.textContent = item.textContent;

  _getItems(wrap).forEach((i) => {
    i.setAttribute('aria-selected', i === item ? 'true' : 'false');
    if (i === item) i.setAttribute('aria-current', 'true');
    else i.removeAttribute('aria-current');
  });

  _closeMenu(wrap);

  if (hiddenSel) {
    const changeEvt = new Event('change', { bubbles: true, cancelable: false });
    hiddenSel.dispatchEvent(changeEvt);
  }
}

/**
 * Bind the dropdown engine to the document. Safe to call multiple times —
 * subsequent calls are no-ops. Must be called after the DOM is ready.
 */
export function bindDropdownEngine() {
  if (typeof document === 'undefined') return;
  if (_engineBound) return;
  _engineBound = true;

  // Click — capture phase so we intercept before app.js bubble listeners.
  document.addEventListener('click', (e) => {
    // Stale-open guard: if a render replaced the DOM without the close-all
    // event (shouldn't happen, but never orphan a body-level menu), close.
    if (_openWrap && !_openWrap.isConnected) _closeMenu(_openWrap, { returnFocus: false });

    // While open, the menu lives on <body>, outside the wrap — clicks inside
    // it must still resolve to the owning wrap.
    let wrap = e.target.closest('.sa-dd-wrap');
    if (!wrap && _portal && e.target instanceof Node && _portal.menu.contains(e.target)) {
      wrap = _portal.wrap;
    }

    if (!wrap) {
      // Click outside → close. A205: this is a USER-INITIATED dismissal (the
      // engine's own contract at the top of this file: "focus return to
      // trigger button on close"), not a render-teardown or viewport-change
      // close — those two pass returnFocus:false deliberately (see
      // _onViewportChange and the single-open-invariant branch in _openMenu)
      // because there the trigger may be mid-re-render or a DIFFERENT menu is
      // about to take focus. Here the trigger is untouched, so the default
      // (returnFocus: true) applies: a keyboard user who dismisses the menu
      // with the pointer keeps their place instead of losing focus to
      // #main-content.
      if (_openWrap) _closeMenu(_openWrap);
      return;
    }

    const btn = _getBtn(wrap);
    const isBtn = btn && (e.target === btn || btn.contains(e.target));
    const isItem = e.target.closest('.sa-dd-item');

    if (isBtn) {
      e.stopPropagation();
      if (wrap.classList.contains('sa-dd-open')) {
        _closeMenu(wrap);
      } else {
        _openMenu(wrap);
      }
      return;
    }

    if (isItem) {
      e.stopPropagation();
      _selectItem(isItem, wrap);
      return;
    }

    // Click on the search box (or the no-matches affordance) inside an open menu
    // must NOT close it — let the input take focus / the user keep typing.
    if (e.target.closest('.sa-dd-search') || e.target.closest('.sa-dd-empty')) {
      e.stopPropagation();
      return;
    }

    if (wrap.classList.contains('sa-dd-open')) {
      _closeMenu(wrap, { returnFocus: false });
    }
  }, true);

  // Keyboard navigation.
  document.addEventListener('keydown', (e) => {
    const activeEl = document.activeElement;
    const wrap = _openWrap || (activeEl && activeEl.closest('.sa-dd-wrap'));
    if (!wrap) return;

    const isOpen = wrap.classList.contains('sa-dd-open');
    const btnFocused = activeEl && _getBtn(wrap) === activeEl;
    if (!isOpen && !btnFocused) return;

    // Searchable: when typing in the search box, navigation/commit still work
    // (Arrows move the highlight, Enter commits, Esc closes) but Space and
    // Home/End must reach the input as text editing, not list controls.
    const inSearch = !!(activeEl && activeEl.classList && activeEl.classList.contains('sa-dd-search'));
    const items = _getVisibleItems(wrap);

    if (e.key === ' ' && inSearch) return;

    if (e.key === 'Enter' || e.key === ' ') {
      if (!isOpen) {
        e.preventDefault();
        _openMenu(wrap);
      } else {
        const focused = _getFocusedItem(wrap);
        if (focused) {
          e.preventDefault();
          _selectItem(focused, wrap);
        }
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!isOpen) { _openMenu(wrap); return; }
      const cur = _getFocusedItem(wrap);
      const idx = cur ? items.indexOf(cur) : -1;
      const next = items[Math.min(idx + 1, items.length - 1)];
      if (next) _focusItem(next, wrap);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen) { _openMenu(wrap); return; }
      const cur = _getFocusedItem(wrap);
      const idx = cur ? items.indexOf(cur) : items.length;
      const prev = items[Math.max(idx - 1, 0)];
      if (prev) _focusItem(prev, wrap);
      return;
    }

    if (e.key === 'Home' && isOpen && !inSearch) {
      e.preventDefault();
      if (items[0]) _focusItem(items[0], wrap);
      return;
    }

    if (e.key === 'End' && isOpen && !inSearch) {
      e.preventDefault();
      const last = items[items.length - 1];
      if (last) _focusItem(last, wrap);
      return;
    }

    if (e.key === 'Tab') {
      if (isOpen) _closeMenu(wrap, { returnFocus: false });
      return;
    }

    if (e.key === 'Escape' && isOpen) {
      e.stopPropagation();
      _closeMenu(wrap);
    }
  });

  // Searchable dropdowns: filter the menu items as the user types.
  document.addEventListener('input', (e) => {
    const t = e.target;
    if (!t || !t.classList || !t.classList.contains('sa-dd-search')) return;
    // The search box sits inside the portaled (body-level) menu, so closest()
    // can't find the wrap — resolve it through the portal link instead.
    let wrap = t.closest && t.closest('.sa-dd-wrap');
    if (!wrap && _portal && _portal.menu.contains(t)) wrap = _portal.wrap;
    if (wrap) {
      _filterItems(wrap, t.value);
      // Filtering changes the menu height — keep the fixed panel anchored.
      if (_portal && _portal.wrap === wrap) {
        _positionPortaledMenu(wrap, _portal.menu);
        try { glassSettle(); } catch (_) { /* material optional */ }
      }
    }
  });

  // D-41: pre-render close path. app.js fires 'sa:dd:close-all' on document
  // before replacing innerHTML so the engine can clean up its _openWrap pointer
  // and run ARIA/focus teardown before the node is destroyed.
  document.addEventListener('sa:dd:close-all', () => {
    if (_openWrap) _closeMenu(_openWrap, { returnFocus: false });
  });
}

// Reset engine binding state — for testing only.
export function _resetEngineForTesting() {
  _popListLayer();
  _finishLeaving();
  _unportalMenu();
  _engineBound = false;
  _openWrap = null;
  _anchor = null;
}

// Reset instance counter — for testing only (avoids id drift across test cases).
export function _resetInstanceCounterForTesting() {
  _instanceCounter = 0;
}
