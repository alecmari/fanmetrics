// components/kit/menu.js — K5, the menu and the combobox (1.9 Plan B,
// Task 11; A11Y-02; mockups/1.9/design-direction.src.html `.menu`; ruling R69).
//
//   menu({ id, items, ariaLabel, from, inline }) -> string
//   combobox({ id, label, action, options, current, searchable, disabled, inline }) -> string
//
// AN ACTION MENU AND A CHOICE LIST. menu() items DO something: a label, an
// optional leading icon (HTML, passes through), optional key caps on the
// right (`keys`, one <kbd class="kit-key"> each, and the row's
// aria-keyshortcuts), `danger` (--bad-ink, and it says so in its own word or
// icon), `disabled` (faded, aria-disabled="true", no data-action, skipped by
// the arrow keys) and `{ divider: true }`. A combobox option is a CHOICE: the
// chosen one has aria-selected="true" AND a check glyph at the row's end.
//
// ROLES. menu(): role="menu" holding real <button role="menuitem"> rows; one
// tab stop (the first enabled row is tabindex="0", the rest "-1"). Up, Down,
// Home and End (wrapping, skipping disabled rows and dividers) come from the
// existing tablist engine, components/xtabs-keys.js (MENU_SELECTOR); Enter
// and Space are native. Opening, placing and closing a menu stay with the
// caller (the popover and dropdown engines); the kit builds no opener.
//
// combobox() is the ARIA "select-only combobox": a real visible <label for>
// tied to the trigger; the trigger is role="combobox" with aria-haspopup,
// aria-expanded, aria-controls (the list's id) and aria-activedescendant
// (empty while closed); the list is role="listbox", each option role="option"
// with a stable id and aria-selected.
//
// ENGINE HOOKS. The combobox has no engine of its own: the one dropdown engine
// (components/dropdown.js bindDropdownEngine) opens it, moves it, picks and
// closes it. These are the hooks it reads, and nothing else is for it:
//   .sa-dd-wrap[data-dd-action]   the widget (the engine looks it up by class)
//   data-dd-look="kit"            ruling R69: the engine leaves the glass skin
//                                 and the spring off this list; it opens on
//                                 the kit's own CSS and closes with
//                                 .is-closing (unportaled on animationend,
//                                 a one-speed fallback, or a cut)
//   select.sa-select-hidden       the value carrier (data-action, change event)
//   .sa-dd-btn                    the trigger
//   .sa-dd-label                  the trigger's text, rewritten on a pick
//   .sa-dd-menu                   the list (portaled to <body> while open)
//   .sa-dd-item[data-value][data-idx]  an option; .sa-dd-item-disabled when off
//   .sa-dd-search / .sa-dd-empty  the searchable box and its no-matches line
// The engine writes .sa-dd-open, .sa-dd-focused, .sa-dd-item-hidden,
// .is-portaled, .is-closing, data-dd-side and data-dd-align. The kit's look
// is on its own kit-* classes (13-kit-menu.css), which state over
// 12-dropdown.css where the hook classes bring an older look.
//
// LOOK. Both lists are the mockup's .menu: the opaque --sf-overlay plane on
// --elev-3 with a faint inset rule, --r-lg corners, 4px padding; rows on
// --ctl-h with concentric inner corners. The highlighted row (hover or
// keyboard position, one look) is --accent-tint with --accent-tint-ink
// (R59). Motion: open scale(.98) to 1 with a fade over --dur-fast on
// --ease-enter from the anchor's corner (`from`, or the engine's side and
// alignment attributes); close is a fade over --dur-fast on --ease-exit.
//
// `inline: true` (.kit-menu--inline, and .kit-combo--inline for an open list
// in flow) is for the kit page and docs only: the same markup sits still in
// its cell instead of floating.
//
// Every value is escaped; `icon` is HTML and passes through. Pure kit
// module: imports only from components/kit/.

import { escapeHtml } from './_html.js';
import { keyCaps, ariaKeys } from './tooltip.js';

export const MENU_ORIGINS = Object.freeze(['top-start', 'top-end', 'bottom-start', 'bottom-end']);

const DATA_NAME = /^[a-z0-9-]+$/;

function dataAttrsHtml(dataAttrs) {
  if (!dataAttrs || typeof dataAttrs !== 'object') return '';
  return Object.entries(dataAttrs).map(([name, value]) => {
    if (!DATA_NAME.test(name)) throw new Error(`menu: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (name === 'action') throw new Error('menu: pass the action as `action`, not in dataAttrs');
    return ` data-${name}="${escapeHtml(value == null ? '' : String(value))}"`;
  }).join('');
}

const CHECK = '<svg class="kit-combo__check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"'
  + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7"/></svg>';
const CHEV = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"'
  + ' stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4.5 6.5l3.5 3.5 3.5-3.5"/></svg>';

// ── menu ────────────────────────────────────────────────────────────────────

function itemHtml(item, { stop, force }) {
  const label = item.label == null ? '' : String(item.label);
  if (label.trim() === '') throw new Error('menu: every item needs a label');
  const off = !!item.disabled;
  const cls = ['kit-menu__item'];
  if (item.danger) cls.push('kit-menu__item--danger');
  if (force) cls.push(force);
  const keys = item.keys == null ? [] : (Array.isArray(item.keys) ? item.keys : [item.keys]);
  const caps = keyCaps(keys);
  return `<button type="button" class="${cls.join(' ')}" role="menuitem" tabindex="${stop ? '0' : '-1'}"`
    + (off ? ' aria-disabled="true"' : `${item.action ? ` data-action="${escapeHtml(item.action)}"` : ''}${dataAttrsHtml(item.dataAttrs)}`)
    + (caps ? ` aria-keyshortcuts="${escapeHtml(ariaKeys(keys))}"` : '')
    + '>'
    + (item.icon ? `<span class="kit-menu__icon" aria-hidden="true">${item.icon}</span>` : '')
    + `<span class="kit-menu__label">${escapeHtml(label)}</span>`
    + (caps ? `<span class="kit-menu__keys" aria-hidden="true">${caps}</span>` : '')
    + '</button>';
}

function renderMenu({ id, items, ariaLabel, from, inline } = {}, force = {}) {
  const origin = from == null ? 'top-start' : from;
  if (!MENU_ORIGINS.includes(origin)) throw new Error(`menu: unknown from "${origin}" (one of ${MENU_ORIGINS.join(', ')})`);
  const list = Array.isArray(items) ? items : [];
  const first = list.findIndex((it) => it && !it.divider && !it.disabled);
  const rows = list.map((it, i) => {
    if (it && it.divider) return '<div class="kit-menu__divider" role="separator"></div>';
    return itemHtml(it || {}, { stop: i === first, force: force.at === i ? force.cls : '' });
  }).join('');
  const idAttr = id != null && id !== '' ? ` id="${escapeHtml(id)}"` : '';
  const name = ariaLabel != null && ariaLabel !== '' ? ` aria-label="${escapeHtml(ariaLabel)}"` : '';
  return `<div class="kit-menu kit-menu--from-${origin}${inline ? ' kit-menu--inline' : ''}"${idAttr} role="menu"${name}>${rows}</div>`;
}

/**
 * menu({ id, items, ariaLabel, from = 'top-start', inline }) -> string
 * `items`: [{ label, action, icon, keys, danger, disabled, dataAttrs } | { divider: true }].
 * `from`: the anchor's corner the menu opens from (MENU_ORIGINS).
 */
export function menu(opts = {}) {
  return renderMenu(opts);
}

// ── combobox ────────────────────────────────────────────────────────────────

function renderCombo({ id, label, action, options, current, searchable, disabled, inline, labelHidden, dataAttrs } = {}, view = {}) {
  if (id == null || String(id).trim() === '') throw new Error('combobox: id is required (the label points at it)');
  if (label == null || String(label).trim() === '') throw new Error('combobox: a visible label is required');
  const cid = escapeHtml(id);
  const listId = `${cid}-list`;
  const labelId = `${cid}-label`;
  const off = !!disabled;
  const opts = (Array.isArray(options) ? options : []).map((o) => ({
    value: o && o.value != null ? String(o.value) : '',
    label: o && o.label != null ? String(o.label) : '',
    disabled: !!(o && o.disabled),
  }));
  // A `current` that matches no option falls back to the first option, as
  // selectWidget does (its label shows opts[0] and its carrier <select>, with
  // no option marked, holds the first option). Here the fallback is explicit,
  // so the label, the carrier and the ticked row all name the same option.
  const want = current == null ? '' : String(current);
  const chosen = opts.find((o) => o.value === want) || opts[0];
  const cur = chosen ? chosen.value : '';
  const open = !!view.open;
  const act = !off && action != null && action !== '' ? escapeHtml(action) : '';
  // dataAttrs ride on the carrier <select> (the element that carries
  // data-action and fires change), so a handler's closest('[data-row]') and
  // its dataset both read them; the dropdown engine portals only the list.
  const carrierData = dataAttrsHtml(dataAttrs);

  const carrier = opts.map((o) => `<option value="${escapeHtml(o.value)}"${o.value === cur ? ' selected' : ''}`
    + `${o.disabled ? ' disabled' : ''}>${escapeHtml(o.label)}</option>`).join('');
  // view.query (the kit page's no-match specimen only): the search box holds
  // the words, rows that do not contain them are hidden and the no-matches
  // line shows, as the dropdown engine's own filter leaves them
  // (components/dropdown.js _filterItems).
  const query = searchable && view.query != null ? String(view.query) : '';
  const q = query.trim().toLowerCase();
  const shows = (o) => !q || o.label.toLowerCase().includes(q);
  const anyShown = opts.some(shows);
  const rows = opts.map((o, i) => {
    const on = o.value === cur;
    const cls = ['sa-dd-item', 'kit-menu__item', 'kit-combo__opt'];
    if (o.disabled) cls.push('sa-dd-item-disabled');
    if (!shows(o)) cls.push('sa-dd-item-hidden');
    if (view.active === i) cls.push('sa-dd-focused');
    return `<button class="${cls.join(' ')}" type="button" id="${listId}-o${i}" role="option"`
      + ` aria-selected="${on ? 'true' : 'false'}"${o.disabled ? ' aria-disabled="true"' : ''}`
      + ` data-value="${escapeHtml(o.value)}" data-idx="${i}" tabindex="-1">`
      + `<span class="kit-menu__label">${escapeHtml(o.label)}</span>${CHECK}</button>`;
  }).join('');
  const activeId = open && view.active != null ? `${listId}-o${view.active}` : '';
  const btnCls = `sa-dd-btn kit-combo__btn${view.force ? ` ${view.force}` : ''}`;
  const listCls = `sa-dd-menu kit-menu kit-combo__list${searchable ? ' sa-dd-searchable' : ''}${open ? ' kit-menu--inline' : ''}`;

  return `<div class="kit-combo${inline || open ? ' kit-combo--inline' : ''}">`
    + `<label class="kit-combo__label${labelHidden ? ' sr-only' : ''}" id="${labelId}" for="${cid}">${escapeHtml(label)}</label>`
    + `<div class="sa-dd-wrap kit-combo__wrap${off ? ' sa-dd-disabled' : ''}${open ? ' sa-dd-open' : ''}"`
    + `${act ? ` data-dd-action="${act}"` : ''} data-dd-look="kit">`
    + `<select class="sa-select-hidden"${act ? ` data-action="${act}"` : ''} aria-hidden="true" tabindex="-1"${off ? ' disabled' : ''}${carrierData}>${carrier}</select>`
    + `<button class="${btnCls}" type="button" id="${cid}" role="combobox" aria-haspopup="listbox"`
    + ` aria-expanded="${open ? 'true' : 'false'}" aria-controls="${listId}" aria-activedescendant="${activeId}"${off ? ' disabled' : ''}>`
    + `<span class="sa-dd-label kit-combo__value">${escapeHtml(chosen ? chosen.label : '')}</span>`
    + `<span class="kit-combo__chev" aria-hidden="true">${CHEV}</span></button>`
    + `<div class="${listCls}" id="${listId}" role="listbox" aria-labelledby="${labelId}">`
    + (searchable
      ? `<input class="sa-dd-search kit-combo__search" type="text" autocomplete="off" placeholder="Search…"`
        + ` aria-label="${escapeHtml(`Search ${label}`)}" aria-controls="${listId}" aria-activedescendant="${activeId}"`
        + `${query ? ` value="${escapeHtml(query)}"` : ''}>`
      : '')
    + rows
    + (searchable ? `<div class="sa-dd-empty kit-combo__empty"${q && !anyShown ? '' : ' hidden'}>No matches</div>` : '')
    + '</div></div></div>';
}

/**
 * combobox({ id, label, action, options, current, searchable, disabled, inline, labelHidden, dataAttrs }) -> string
 * `id` is the trigger's id (the <label for> points at it); `options`:
 * [{ value, label, disabled? }]; `action` is the carrier <select>'s
 * data-action, read by the app's change delegation. `disabled` drops the
 * action and disables the trigger. `labelHidden` keeps the <label for> and
 * its id (the listbox's aria-labelledby) for assistive tech only (sr-only).
 * `dataAttrs` ({ name: value }) are written on the carrier <select>;
 * data-action is refused (use `action`). Throws without an id or a label.
 */
export function combobox(opts = {}) {
  return renderCombo(opts);
}

// ── states and specimens ────────────────────────────────────────────────────

export const STATES = Object.freeze(['open', 'item-focus', 'row-pressed', 'with-keys', 'disabled-item', 'danger-item',
  'closed', 'closed-hover', 'closed-pressed', 'closed-focus', 'active-option', 'searchable', 'no-match', 'off', 'label-hidden']);

const ICON = {
  copy: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5"/></svg>',
  rename: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10.5 3l2.5 2.5L6 12.5H3.5V10z"/></svg>',
  export: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V2.5M5 5.5l3-3 3 3M3 10v2.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V10"/></svg>',
  trash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5"/></svg>',
};

const VIEW_ITEMS = [
  { label: 'Copy link', action: 'kit-noop', icon: ICON.copy },
  { label: 'Rename', action: 'kit-noop', icon: ICON.rename },
  { label: 'Export', action: 'kit-noop', icon: ICON.export },
];
const KEY_ITEMS = [
  { label: 'Copy link', action: 'kit-noop', icon: ICON.copy, keys: ['⌘', 'L'] },
  { label: 'Rename', action: 'kit-noop', icon: ICON.rename, keys: ['⌘', 'R'] },
  { label: 'Export', action: 'kit-noop', icon: ICON.export, keys: ['⇧', '⌘', 'E'] },
];
const SHOW = [
  { value: 'week', label: 'Weekly change' },
  { value: 'total', label: 'Running total' },
  { value: 'track', label: 'Per track' },
];
const ARTISTS = [
  { value: 'a', label: 'Elias Thorne' },
  { value: 'b', label: 'Delia Marsh' },
  { value: 'c', label: 'Aria Waves' },
  { value: 'd', label: 'North Pier' },
];

const m = (opts, force) => renderMenu({ ariaLabel: 'View actions', inline: true, ...opts }, force);
const cb = (id, extra, view) => renderCombo({ id, label: 'Show', action: 'kit-noop', options: SHOW, current: 'total', ...extra }, view);
const pair = (a, b) => `<div class="kit-menu-pair">${a}${b}</div>`;
const spec = (state, label, html) => Object.freeze({ state, label, html });

export const SPECIMENS = Object.freeze([
  spec('open', 'An open action menu, and an open choice list with its chosen row ticked',
    pair(m({ id: 'kitsp-menu-open', items: VIEW_ITEMS }), cb('kitsp-combo-open', {}, { open: true }))),
  spec('item-focus', 'The arrow keys or the pointer are on a row',
    pair(m({ id: 'kitsp-menu-focus', items: VIEW_ITEMS }, { at: 1, cls: 'is-focus' }),
      m({ id: 'kitsp-menu-hover', items: VIEW_ITEMS }, { at: 2, cls: 'is-hover' }))),
  spec('row-pressed', 'A row held down: a deeper tint, no scale',
    pair(m({ id: 'kitsp-menu-pressed', items: VIEW_ITEMS }, { at: 1, cls: 'is-pressed' }), '')),
  spec('with-keys', 'Rows that have a shortcut show it, one cap per key',
    pair(m({ id: 'kitsp-menu-keys', items: KEY_ITEMS }), '')),
  spec('disabled-item', 'A row that cannot run now is faded and skipped by the arrow keys',
    pair(m({ id: 'kitsp-menu-off', items: [VIEW_ITEMS[0], VIEW_ITEMS[1], { ...VIEW_ITEMS[2], label: 'Export (no rows yet)', disabled: true }] }), '')),
  spec('danger-item', 'A row that removes something says so, in red ink, below a divider',
    pair(m({ id: 'kitsp-menu-danger', items: [VIEW_ITEMS[0], VIEW_ITEMS[1], { divider: true }, { label: 'Delete view', action: 'kit-noop', icon: ICON.trash, danger: true }] }), '')),
  spec('closed', 'A labelled choice, closed', cb('kitsp-combo-closed', { inline: true })),
  spec('closed-hover', 'The pointer is on it', cb('kitsp-combo-hover', { inline: true }, { force: 'is-hover' })),
  spec('closed-pressed', 'Held down: the sunken plane, no scale', cb('kitsp-combo-pressed', { inline: true }, { force: 'is-pressed' })),
  spec('closed-focus', 'Keyboard focus on it', cb('kitsp-combo-focus', { inline: true }, { force: 'is-focus' })),
  spec('active-option', 'Open, the arrow keys on a row that is not the chosen one',
    cb('kitsp-combo-active', {}, { open: true, active: 2 })),
  spec('searchable', 'A long list takes a search box at its top',
    renderCombo({ id: 'kitsp-combo-search', label: 'Artist', action: 'kit-noop', options: ARTISTS, current: 'b', searchable: true }, { open: true, active: 1 })),
  spec('no-match', 'Words that match nothing: the list says so',
    renderCombo({ id: 'kitsp-combo-nomatch', label: 'Artist', action: 'kit-noop', options: ARTISTS, current: 'b', searchable: true }, { open: true, query: 'Zed' })),
  spec('off', 'A choice that cannot change now', cb('kitsp-combo-off', { inline: true, disabled: true })),
  spec('label-hidden', 'The row names it: the label is there for assistive tech only',
    cb('kitsp-combo-label-hidden', { inline: true, labelHidden: true })),
]);
