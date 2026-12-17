// components/filter-field-keys.js — the keys of the K4 filter field (1.9
// Plan B, Task 19; ruling R86; components/kit/filter-field.js).
//
// The kit adds no listeners; this module is the field's behaviour. It is
// started once in app.js initSocialApp(), next to initXtabsKeys(), and is
// idempotent. It acts only when the event's target is a kit filter input
// (FILTER_INPUT_SELECTOR) and never with Cmd, Ctrl or Alt held.
//
//   Backspace, input empty, a token present
//              click the data-last token's remove button: the remove is the
//              screen's own `<prefix>-remove` action (focus stays in the input)
//   ArrowDown / ArrowUp
//              move the active option (wrapping): aria-activedescendant on
//              the input, `.is-active` and aria-selected="true" on the row,
//              scrollIntoView({ block: 'nearest' })
//   Home / End with an active option: the first / last option; without one
//              they move the caret as usual
//   Enter      with an active option: click it (`<prefix>-add`); with none it
//              is let through (a screen may take it as "apply the draft")
//   Escape     the open list is ONE watched, non-modal layer on the focus
//              stack (core/focus-layers.js watchLayer, as chromePopsLayer()
//              does it). Escape closes the list before anything under it:
//              the list is hidden, aria-expanded goes "false" and focus stays
//              in the input. The next `input` event shows it again. The layer
//              is present only while the input of a field with a shown list
//              has focus, so a list drawn still on the kit page is no layer.
//   Tab        never trapped (the layer is non-modal)
//   Starters   a list drawn with data-starters (1.9 Plan D Task 15a) shows
//              while the input has focus and an empty value (focusin, and
//              syncFilterField after a render); the first typed character,
//              Escape and focusout hide it again
//
// IME: a key with isComposing (or keyCode 229) is left to the IME. Shift+Home
// and Shift+End are left alone (text selection). After Escape, ArrowDown
// reopens the list on its first row; until then a re-render keeps it closed
// (syncFilterField re-hides it).
//
// updateFilterCount(countEl, count, resultNoun) keeps the count's live region
// in place across renders (see the kit file's header).
//
// One bubble-phase keydown listener, one input listener, one mousedown
// listener (a press on a suggestion or on the field's empty space keeps focus
// in the input) and focusin / focusout on the document. No capture-phase key
// listener: the focus stack's own is the only one (tests/r19-b-focus-layers).
//
// THE LIVE INPUT ACROSS A RENDER. A screen that redraws the field while the
// input has focus gets the same live <input> back (the focus island), so the
// fresh markup's aria-expanded / aria-controls / aria-activedescendant do not
// reach it. syncFilterField(input) makes the input agree with the list that
// is drawn now; the engine calls it on each key and input and, while a
// filter input has focus, after every change to the document's children (one
// MutationObserver, connected on focusin and disconnected on focusout).

import { watchLayer } from '../core/focus-layers.js';
import { nodesFromMarkup } from '../core/markup-nodes.js';
import { rollMarkup, rollTo, countNoun } from './kit/index.js';

export const FILTER_INPUT_SELECTOR = 'input.kit-filter__input[role="combobox"]';
const FIELD = '.kit-filter';
const LIST = '[role="listbox"]';
const OPTION = '[role="option"]';

let _inited = false;
let _unwatch = null;
let _observer = null;
let _listeners = [];
// Inputs whose list Escape closed: kept closed across a re-render until the
// next input event or ArrowDown (the APG combobox pattern).
const _dismissed = new Set();
const keyOf = (input) => input.id || input;

const isInput = (el) => !!(el && typeof el.matches === 'function' && el.matches(FILTER_INPUT_SELECTOR));
const fieldOf = (input) => (input && typeof input.closest === 'function' ? input.closest(FIELD) : null);
const listOf = (input) => { const f = fieldOf(input); return f ? f.querySelector(LIST) : null; };
const shown = (list) => !!(list && !list.hasAttribute('hidden'));
// A starter list (data-starters, 1.9 Plan D Task 15a): shown only while its
// input has focus and an empty value, and Escape has not closed it.
const isStarters = (list) => !!(list && list.hasAttribute('data-starters'));
const optionsOf = (list) => (list ? Array.from(list.querySelectorAll(OPTION)) : []);

function setAttr(el, name, value) {
  if (value == null) { if (el.hasAttribute(name)) el.removeAttribute(name); return; }
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function activeOption(input, list) {
  const id = input.getAttribute('aria-activedescendant');
  if (!id || !list) return null;
  return optionsOf(list).find((o) => o.id === id) || null;
}

/**
 * syncFilterField(input) -> true when `input` is a kit filter input (its
 * attributes now agree with the drawn list), false (nothing written) for
 * anything else. aria-expanded is "true" only while a shown listbox exists;
 * aria-controls names it while it exists; aria-activedescendant is kept only
 * when it names a row of that list drawn as active.
 */
export function syncFilterField(input) {
  if (!isInput(input)) return false;
  const list = listOf(input);
  if (list && _dismissed.has(keyOf(input)) && !list.hasAttribute('hidden')) list.setAttribute('hidden', '');
  if (isStarters(list)) syncStarters(input, list);
  setAttr(input, 'aria-expanded', shown(list) ? 'true' : 'false');
  // A hidden starter list is not pointed at; any other drawn list is.
  setAttr(input, 'aria-controls', list && list.id && (!isStarters(list) || shown(list)) ? list.id : null);
  const act = activeOption(input, list);
  if (!act || !shown(list) || !act.classList.contains('is-active')) setAttr(input, 'aria-activedescendant', null);
  return true;
}

function syncStarters(input, list) {
  const doc = input.ownerDocument;
  const want = !!doc && doc.activeElement === input && String(input.value || '') === '' && !_dismissed.has(keyOf(input));
  if (want && list.hasAttribute('hidden')) list.removeAttribute('hidden');
  else if (!want && !list.hasAttribute('hidden')) { setActive(input, list, null); list.setAttribute('hidden', ''); }
}

function setActive(input, list, next) {
  for (const o of optionsOf(list)) {
    if (o === next) continue;
    if (o.classList.contains('is-active')) o.classList.remove('is-active');
    setAttr(o, 'aria-selected', 'false');
  }
  if (!next) { setAttr(input, 'aria-activedescendant', null); return; }
  next.classList.add('is-active');
  setAttr(next, 'aria-selected', 'true');
  setAttr(input, 'aria-activedescendant', next.id);
  if (typeof next.scrollIntoView === 'function') next.scrollIntoView({ block: 'nearest' });
}

function closeList(input) {
  const list = listOf(input);
  if (!list) return;
  setActive(input, list, null);
  list.setAttribute('hidden', '');
  _dismissed.add(keyOf(input));
  syncFilterField(input);
}

function reopenList(input) {
  _dismissed.delete(keyOf(input));
  const list = listOf(input);
  if (list && list.hasAttribute('hidden')) list.removeAttribute('hidden');
  syncFilterField(input);
  return list;
}

function onKeydown(event) {
  // A key that is part of an IME composition belongs to the IME.
  if (event.isComposing || event.keyCode === 229) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const input = event.target;
  if (!isInput(input)) return;
  syncFilterField(input);
  // After Escape closed the list, ArrowDown opens it again on its first row.
  if (event.key === 'ArrowDown' && _dismissed.has(keyOf(input))) {
    const again = reopenList(input);
    const first = optionsOf(again)[0];
    if (!first) return;
    event.preventDefault();
    setActive(input, again, first);
    return;
  }
  const list = listOf(input);
  const opts = shown(list) ? optionsOf(list) : [];
  const act = activeOption(input, list);
  const at = act ? opts.indexOf(act) : -1;
  const key = event.key;

  if (key === 'Backspace') {
    if (String(input.value || '') !== '') return;
    const field = fieldOf(input);
    const last = field ? field.querySelector('.kit-token__x[data-last]') : null;
    if (!last) return;
    event.preventDefault();
    last.click();
    return;
  }
  if ((key === 'ArrowDown' || key === 'ArrowUp') && opts.length) {
    event.preventDefault();
    let i;
    if (key === 'ArrowDown') i = at < 0 || at === opts.length - 1 ? 0 : at + 1;
    else i = at <= 0 ? opts.length - 1 : at - 1;
    setActive(input, list, opts[i]);
    return;
  }
  // Shift+Home / Shift+End select text, whatever the list shows.
  if ((key === 'Home' || key === 'End') && at >= 0 && !event.shiftKey) {
    event.preventDefault();
    setActive(input, list, key === 'Home' ? opts[0] : opts[opts.length - 1]);
    return;
  }
  if (key === 'Enter' && at >= 0) {
    event.preventDefault();
    act.click();
  }
}

function onInput(event) {
  const input = event.target;
  if (!isInput(input)) return;
  reopenList(input);
}

// A press on a suggestion, or on the field's own empty space, keeps focus in
// the input (the click that follows still reaches the screen's action).
function onMousedown(event) {
  const t = event.target;
  if (!t || typeof t.closest !== 'function') return;
  const opt = t.closest(`${FIELD} ${OPTION}`);
  const field = t.classList && t.classList.contains('kit-filter__field') ? t : null;
  if (!opt && !field) return;
  const input = (opt || field).closest(FIELD).querySelector(FILTER_INPUT_SELECTOR);
  if (!input) return;
  event.preventDefault();
  if (field && typeof input.focus === 'function') input.focus();
}

function onFocusin(event) {
  const input = event.target;
  if (!isInput(input)) return;
  syncFilterField(input);
  if (_observer || typeof MutationObserver === 'undefined') return;
  const doc = input.ownerDocument;
  _observer = new MutationObserver(() => {
    const now = doc.activeElement;
    if (isInput(now)) { syncFilterField(now); return; }
    // Focus has left every filter input: the watch must not outlive the field.
    if (_observer) { _observer.disconnect(); _observer = null; }
  });
  _observer.observe(doc.body, { childList: true, subtree: true });
}

function onFocusout(event) {
  const input = event.target;
  if (!isInput(input)) return;
  if (_observer) { _observer.disconnect(); _observer = null; }
  // A starter list goes with the focus; the next focus shows it again.
  const list = listOf(input);
  if (isStarters(list)) {
    _dismissed.delete(keyOf(input));
    setActive(input, list, null);
    if (!list.hasAttribute('hidden')) list.setAttribute('hidden', '');
    setAttr(input, 'aria-expanded', 'false');
    setAttr(input, 'aria-controls', null);
  }
}

/** The watched layer: the field whose input has focus, while its list is shown. */
export function filterListLayer(doc) {
  const focused = () => { const a = doc.activeElement; return isInput(a) ? a : null; };
  return {
    present: () => { const i = focused(); return !!(i && shown(listOf(i))); },
    root: () => fieldOf(focused()),
    onClose: () => { const i = focused(); if (i) closeList(i); },
    modal: false,
    doc,
  };
}

/** initFilterFieldKeys() — start the engine once (app.js). Idempotent. */
export function initFilterFieldKeys() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  const doc = document;
  _listeners = [['keydown', onKeydown], ['input', onInput], ['mousedown', onMousedown], ['focusin', onFocusin], ['focusout', onFocusout]];
  for (const [type, fn] of _listeners) doc.addEventListener(type, fn);
  _unwatch = watchLayer(filterListLayer(doc));
}

/** Test seam: unbind everything so a test can start the engine again. */
export function __resetFilterFieldKeysForTest() {
  if (typeof document !== 'undefined') {
    for (const [type, fn] of _listeners) document.removeEventListener(type, fn);
  }
  _listeners = [];
  if (_unwatch) { _unwatch(); _unwatch = null; }
  if (_observer) { _observer.disconnect(); _observer = null; }
  _dismissed.clear();
  _inited = false;
}

// ── the count, updated in place ─────────────────────────────────────────────

function clearNode(node) {
  for (const c of [...node.childNodes]) node.removeChild(c);
}

/**
 * updateFilterCount(countEl, count, resultNoun) -> true when the words changed.
 * Updates the filter field's live region (<id>-count) IN PLACE, so it is never
 * re-inserted (a region inserted with its words already in it is often not
 * announced). A number goes through rollTo and the noun's text; 0 is the text
 * "No <nouns> match"; null (or not a number) empties it. The same words write
 * nothing. Returns false, writing nothing, when `countEl` is not a
 * `.kit-filter__count`.
 */
export function updateFilterCount(countEl, count, resultNoun) {
  if (!countEl || !countEl.classList || !countEl.classList.contains('kit-filter__count')) return false;
  const doc = countEl.ownerDocument;
  const n = typeof count === 'number' && Number.isFinite(count) && count >= 0 ? Math.round(count) : null;
  const roll = countEl.querySelector('.kit-roll');
  if (n === null || n === 0) {
    const words = n === 0 ? `No ${countNoun(2, resultNoun)} match` : '';
    if (!roll && countEl.textContent === words) return false;
    clearNode(countEl);
    countEl.textContent = words;
    return true;
  }
  const noun = ` ${countNoun(n, resultNoun)}`;
  if (!roll) { // from "No posts match" (or empty) to a number
    clearNode(countEl);
    for (const node of nodesFromMarkup(rollMarkup(n), doc)) countEl.appendChild(node);
    const span = doc.createElement('span');
    span.className = 'kit-filter__noun';
    span.textContent = noun;
    countEl.appendChild(span);
    return true;
  }
  let changed = rollTo(roll, n);
  const nounEl = countEl.querySelector('.kit-filter__noun');
  if (nounEl && nounEl.textContent !== noun) { nounEl.textContent = noun; changed = true; }
  return changed;
}
