// overlays/what-else/keys.js — W opens "What else happened" on a focused move
// (1.9 Plan D, Group 0, Task 7b; Plan B Task 21 left W to the feature it
// opens, core/list-keys.js).
//
//   initWhatElseKey(doc = document, { ctx = () => state }) -> boolean (once per document)
//
// One BUBBLE-phase keydown listener (never capture: the R71 list in
// tests/r19-b-focus-layers.test.js stays as it is). It acts only on `w` or
// `W` with no Cmd, Ctrl or Alt, not already handled, not a repeat, not while
// typing in a text field, with focus inside an element carrying
// data-we-from, and with no focus layer above that element (layerAbove), so
// an open sheet, menu or dialog keeps the key. Inside the What else sheet
// itself W does nothing. Anything else passes untouched.

import { isTextField } from '../../core/undo-stack.js';
import { layerAbove } from '../../core/focus-layers.js';
import { state } from '../../state/index.js';
import { NUM_MENU_ROOT_ID } from '../../components/number-menu.js';
import { openWhatElse, weWindowOf, openerAfterMenu, WE_ROOT_ID } from './index.js';

const _bound = new WeakSet();

function _inSheet(el) {
  return !!(el && typeof el.closest === 'function' && el.closest(`#${WE_ROOT_ID}`));
}

export function initWhatElseKey(doc = (typeof document !== 'undefined' ? document : null), { ctx = () => state } = {}) {
  if (!doc || typeof doc.addEventListener !== 'function' || _bound.has(doc)) return false;
  _bound.add(doc);
  doc.addEventListener('keydown', (event) => {
    if (!event || (event.key !== 'w' && event.key !== 'W')) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.defaultPrevented || event.repeat) return;
    const el = doc.activeElement || event.target;
    if (!el || el === doc.body || isTextField(el) || _inSheet(el)) return;
    const win = weWindowOf(el);
    if (!win) return;
    if (layerAbove(win.host)) return;
    event.preventDefault();
    // W on the number menu's own item: the menu closes and the number (or
    // the focused element) is the opener, never the removed item.
    const inMenu = typeof el.closest === 'function' && el.closest(`#${NUM_MENU_ROOT_ID}`);
    const opener = inMenu ? openerAfterMenu(doc, null) : el;
    openWhatElse({ from: win.from, to: win.to, series: win.series, accountId: win.accountId, opener, ctx: ctx() || {} });
  });
  return true;
}
