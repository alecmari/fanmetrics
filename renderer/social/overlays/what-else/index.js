// overlays/what-else/index.js — the "What else happened" sheet (1.9 Plan D,
// Group 0, Task 7b; PLAN X1).
//
//   openWhatElse({ from, to, series = null, opener, ctx }) -> Promise<void>
//   closeWhatElse({ restoreFocus = true }), isWhatElseOpen()
//   weWindowOf(el) -> { from, to, series, accountId } | null   (data-we-* on el or an ancestor)
//   WE_ROOT_ID = 'what-else-root'; actions 'what-else-open', 'what-else-close', 'what-else-pin'
//
// ENTRY. A move (a bar, a lens point, an unusual-move card, a Today tile)
// carries data-we-from="YYYY-MM-DD" data-we-to="YYYY-MM-DD" and optionally
// data-we-series="<weekly-brief series key>" on itself or an ancestor
// (components/number-menu.js numAttrs({ we }) writes them on a number). W on a
// focused move (overlays/what-else/keys.js), the number menu's fourth item,
// or a click on a [data-action="what-else-open"] opens the sheet.
//
// THE SHEET. One sheet host (components/sheet-host.js) in #what-else-root on
// <body>: a modal layer, Escape closes it and focus goes back to the opener.
// It opens at once with the kit skeleton and says "Loading what else
// happened."; then it paints the model (overlays/what-else/model.js). The
// app's lines say timing only; the owner's own words (a caption, a note) are
// drawn apart as a quote. Every line with source facts carries its source
// card; the host merges those cards over the screen's while open and puts the
// screen's popover context back on close.

import { skeleton, emptyState } from '../../components/kit/empty.js';
import { tray } from '../../components/kit/tray.js';
import { sourceTrigger } from '../../components/kit/source-card.js';
import { button } from '../../components/kit/button.js';
import { openSheetHost } from '../../components/sheet-host.js';
import { closeNumberMenu, isNumberMenuOpen, numberMenuHost } from '../../components/number-menu.js';
import { pinToReport } from '../../core/pin-report.js';
import { showToast } from '../../core/toast.js';
import { registerActions } from '../../core/events.js';
import { escapeHtml } from '../../lib.js';
import { fmtDay } from '../../lib/passport-format.js';
import { whatElseVM, clampWindow } from './model.js';

export const WE_ROOT_ID = 'what-else-root';
const SHEET_ID = 'what-else';
const TITLE = 'What else happened';
const LOADING = 'Loading what else happened.';
const NO_ARTIST = 'Choose an artist to see what else happened.';
const NOT_LISTED = 'This artist is not in your list.';
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;

let _host = null;
let _token = 0;

const attr = (el, name) => (el && typeof el.getAttribute === 'function' ? el.getAttribute(name) : null);

/** weWindowOf(el) -> the window named by data-we-* on el or its closest ancestor, or null. */
export function weWindowOf(el) {
  const host = el && typeof el.closest === 'function' ? el.closest('[data-we-from]') : null;
  if (!host) return null;
  const from = attr(host, 'data-we-from');
  const to = attr(host, 'data-we-to');
  if (!RE_DAY.test(String(from || '')) || !RE_DAY.test(String(to || '')) || from > to) return null;
  const series = attr(host, 'data-we-series');
  const accountId = attr(host, 'data-we-account');
  return { from, to, series: series ? series : null, accountId: accountId ? accountId : null, host };
}

/** isWhatElseOpen() -> true while the sheet is up. */
export function isWhatElseOpen() {
  return !!(_host && _host.isOpen());
}

/** closeWhatElse({ restoreFocus = true }) -> true when the sheet was open. */
export function closeWhatElse({ restoreFocus = true } = {}) {
  _token += 1;
  const h = _host;
  _host = null;
  return h ? h.close({ restoreFocus }) : false;
}

/**
 * openerAfterMenu(doc, fallback) -> where focus returns when the sheet
 * closes. From the number menu (its item is the target, or W was pressed on
 * it), the menu is closed first so focus is back on the number; the focused
 * element is the opener when it is still on the page, else the menu's number
 * host, else `fallback`. Never a node the menu close removed.
 */
export function openerAfterMenu(doc, fallback = null) {
  const menuHost = isNumberMenuOpen() ? numberMenuHost() : null;
  if (isNumberMenuOpen()) closeNumberMenu();
  const active = doc ? doc.activeElement : null;
  if (active && doc && active !== doc.body && doc.body && doc.body.contains(active)) return active;
  return menuHost || fallback;
}

function _rangeText(from, to) {
  return `${fmtDay(from)} to ${fmtDay(to)}`;
}

// SHARED-F I-2: the artist's name from the workspace list, or null.
function _artistName(c, id) {
  const list = c && c.workspace && Array.isArray(c.workspace.artists) ? c.workspace.artists : [];
  const a = list.find((x) => x && String(x.id) === String(id));
  return a && a.name ? String(a.name) : null;
}

// The name to say when the sheet is not the active artist's, else null.
function _otherName(c, id) {
  return String(id) !== String((c && c.activeArtistId) || '') ? _artistName(c, id) : null;
}

function _head(range, note, who = null) {
  return `<div class="we-head"><p class="we-range">${escapeHtml(range)}</p>`
    + (who ? `<p class="we-artist">For ${escapeHtml(who)}</p>` : '')
    + (note ? `<p class="we-note">${escapeHtml(note)}</p>` : '')
    + '</div>';
}

function _item(it) {
  const day = it.cardId && it.dayText
    ? sourceTrigger({ id: it.cardId, label: it.dayText })
    // A line with source facts and no day still puts its source in reach (S6 m5).
    : (it.cardId ? sourceTrigger({ id: it.cardId, label: 'Source' }) : `<span class="we-day-text">${escapeHtml(it.dayText || '')}</span>`);
  return '<li class="we-item">'
    + `<span class="we-day">${day}</span>`
    + `<p class="we-line">${escapeHtml(it.text)}</p>`
    + (it.quote ? `<blockquote class="we-quote">${escapeHtml(`“${it.quote}”`)}</blockquote>` : '')
    + '</li>';
}

function _group(g) {
  const body = (g.rate ? `<p class="we-rate">${escapeHtml(g.rate)}</p>` : '')
    + `<ul class="we-items">${g.items.map(_item).join('')}</ul>`;
  const kind = String(g.kind || 'group').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return tray({ id: `we-group-${kind}`, label: g.label, body, cls: 'we-group' });
}

function _held(text) {
  return text ? `<p class="we-held">${escapeHtml(text)}</p>` : '';
}

function _view(vm, win) {
  if (vm.state === 'unavailable') {
    return { title: TITLE, body: emptyState({ line: vm.line }), foot: '', sourceCards: null, live: vm.line };
  }
  const range = _rangeText(win.from, win.to);
  if (vm.state === 'empty') {
    return {
      title: TITLE,
      body: _head(range, vm.note, win.artistName) + emptyState({ line: vm.line }) + _held(vm.heldHere),
      foot: '',
      sourceCards: null,
      live: win.artistName ? `For ${win.artistName}: ${vm.line}` : vm.line,
    };
  }
  const pin = button({
    label: 'Pin to Reports',
    action: 'what-else-pin',
    kind: 'plain',
    size: 'sm',
    dataAttrs: { 'we-from': win.from, 'we-to': win.to, 'we-series': win.series || null, 'we-account': win.accountId || null },
  });
  return {
    title: vm.title,
    body: `<div class="we-sheet">${_head(vm.range, vm.note, win.artistName)}<div class="we-groups">${vm.groups.map(_group).join('')}</div></div>`,
    foot: `<div class="we-foot">${_held(vm.heldHere)}${pin}</div>`,
    sourceCards: vm.cards,
    live: win.artistName ? `${TITLE} for ${win.artistName}, ${vm.range}.` : `${TITLE}, ${vm.range}.`,
  };
}

function _bridge() {
  const w = typeof window !== 'undefined' ? window : null;
  const we = w && w.api && w.api.v2 && w.api.v2.crossData && w.api.v2.crossData.whatElse;
  return we && typeof we.load === 'function' ? we : null;
}

async function _load(accountId, win) {
  const we = _bridge();
  if (!we) return null;
  const range = { from: win.from, to: win.to };
  if (win.series) range.seriesKey = win.series;
  try {
    return await we.load(accountId, range);
  } catch (_) {
    return null;
  }
}

/**
 * openWhatElse({ from, to, series, accountId, opener, ctx }) -> Promise<void>.
 * The artist is the move's own (`accountId`, from data-we-account), else
 * ctx.activeArtistId. Without two readable days it does nothing; without an
 * artist it says "Choose an artist to see what else happened." (SHARED-F I4).
 */
export async function openWhatElse({ from, to, series = null, accountId: own = null, opener = null, ctx = {} } = {}) {
  if (!RE_DAY.test(String(from || '')) || !RE_DAY.test(String(to || '')) || from > to) return;
  const accountId = own ? String(own) : (ctx && ctx.activeArtistId ? String(ctx.activeArtistId) : null);
  if (!accountId) {
    if (isNumberMenuOpen()) closeNumberMenu({ restoreFocus: false });
    showToast('info', NO_ARTIST);
    return;
  }
  if (isNumberMenuOpen()) closeNumberMenu({ restoreFocus: false });
  // SHARED-F I-2: a sheet for another artist names them; one not in the list opens nothing.
  const isActive = accountId === String((ctx && ctx.activeArtistId) || '');
  const artistName = isActive ? null : _artistName(ctx, accountId);
  if (!isActive && !artistName) {
    showToast('info', NOT_LISTED);
    return;
  }
  const clamp = clampWindow(from, to);
  const win = { from: clamp.from, to: clamp.to, series: series || null, accountId, artistName };
  const token = ++_token;
  const onClose = () => { if (_host && !_host.isOpen()) _host = null; };
  _host = openSheetHost({
    rootId: WE_ROOT_ID,
    id: SHEET_ID,
    title: TITLE,
    body: skeleton({ kind: 'rows', rows: 4 }),
    foot: '',
    opener,
    onClose,
    live: LOADING,
    sourceCards: null,
  });
  const host = _host;
  if (!host) return;
  const answer = await _load(accountId, win);
  if (token !== _token || !host.isOpen()) return;
  host.update(_view(whatElseVM(answer, clamp), win));
}

const _closeAction = (_t, _ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  closeWhatElse();
};

registerActions({
  'what-else-open': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const win = weWindowOf(target);
    if (!win) return undefined;
    const opener = openerAfterMenu(typeof document !== 'undefined' ? document : null, win.host || target);
    return openWhatElse({ from: win.from, to: win.to, series: win.series, accountId: win.accountId, opener, ctx });
  },
  'what-else-close': _closeAction,
  // The kit sheet's close button and veil carry `<sheet id>-close`.
  [`${SHEET_ID}-close`]: _closeAction,
  'what-else-pin': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return undefined;
    const from = attr(target, 'data-we-from');
    const to = attr(target, 'data-we-to');
    if (!RE_DAY.test(String(from || '')) || !RE_DAY.test(String(to || ''))) return undefined;
    const series = attr(target, 'data-we-series');
    const own = attr(target, 'data-we-account');
    const accountId = own ? String(own) : (ctx && ctx.activeArtistId ? String(ctx.activeArtistId) : null);
    const payload = accountId ? {
      accountId,
      kind: 'what-else',
      ref: `${from}..${to}${series ? `|${series}` : ''}`,
      label: _otherName(ctx, accountId)
        ? `What else happened for ${_otherName(ctx, accountId)}, ${_rangeText(from, to)}`
        : `What else happened, ${_rangeText(from, to)}`,
      valueText: null,
      asOf: to,
      route: ctx && typeof ctx.route === 'string' ? ctx.route : null,
      section: null,
    } : null;
    return pinToReport(payload, { noArtist: !accountId });
  },
});

/** Test seam: nothing open. */
export function __resetWhatElseForTest() {
  closeWhatElse({ restoreFocus: false });
}
