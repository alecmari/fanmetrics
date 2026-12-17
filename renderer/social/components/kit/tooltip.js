// components/kit/tooltip.js — K7, the tooltip, and the key cap (1.9 Plan B,
// Task 11; mockups/1.9/design-direction.src.html `.kbd`, and the inverse
// plane its toast is drawn on).
//
//   tip(label, { keys }) -> string        ' data-tip="…" data-tip-keys="…"'
//   tipBubble({ label, keys, inline }) -> string
//   keyCaps(keys) -> string               one <kbd class="kit-key"> per key
//   ariaKeys(keys) -> string              'Shift+Meta+K' for aria-keyshortcuts
//
// A TOOLTIP IS A NAME AND A SHORTCUT, NEVER A SENTENCE. tip() takes a short
// label and key caps only; a label over TIP_MAX (60) characters throws,
// because that content belongs in a source card (the ⓘ popover). An empty
// label throws too. A key is one glyph or word with no space in it ('⌘',
// 'K', 'Esc'); data-tip-keys holds them space-separated.
//
// A tooltip is never the only carrier of a name: the control keeps its own
// aria-label (and aria-keyshortcuts where it has a shortcut). The drawn
// bubble repeats what the control already says, so the engine marks the live
// bubble aria-hidden; see components/popover.js initTips().
//
// The engine. components/popover.js initTips() draws tipBubble() for any
// element carrying data-tip (and data-tip-keys): after a short hold on mouse
// hover, at once on keyboard focus, never on touch, and it takes no focus and
// no Escape of its own. The kit adds no listeners.
//
// `inline: true` gives .kit-tip--inline, the bubble drawn in flow: for the kit
// page and docs only. In real use the engine places it (position: fixed).
//
// THE KEY CAP. .kit-key (the mockup's .kbd) is styled once, in
// 13-kit-tooltip.css; the menu (K5) reuses it and does not restyle it.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

/** The longest label a tooltip takes. Longer is a sentence: a source card. */
export const TIP_MAX = 60;

const KEY_NAMES = Object.freeze({
  '⌘': 'Meta', '⇧': 'Shift', '⌥': 'Alt', '⌃': 'Control', '↩': 'Enter', '⏎': 'Enter',
  '⌫': 'Backspace', '⌦': 'Delete', '⇥': 'Tab', '←': 'ArrowLeft', '→': 'ArrowRight',
  '↑': 'ArrowUp', '↓': 'ArrowDown', Esc: 'Escape', esc: 'Escape', Space: 'Space',
});

function keyList(keys, who) {
  if (keys == null) return [];
  const list = Array.isArray(keys) ? keys : [keys];
  return list.map((k) => {
    const s = String(k ?? '');
    if (s === '' || /\s/.test(s)) throw new Error(`${who}: a key is one glyph or word with no space ("${s}")`);
    return s;
  });
}

/** keyCaps(keys) -> one <kbd class="kit-key"> per key (escaped). */
export function keyCaps(keys) {
  return keyList(keys, 'keyCaps').map((k) => `<kbd class="kit-key">${escapeHtml(k)}</kbd>`).join('');
}

/** ariaKeys(keys) -> the aria-keyshortcuts value ('⇧ ⌘ K' -> 'Shift+Meta+K'). */
export function ariaKeys(keys) {
  return keyList(keys, 'ariaKeys').map((k) => KEY_NAMES[k] || (k.length === 1 ? k.toUpperCase() : k)).join('+');
}

function needLabel(label, who) {
  const s = label == null ? '' : String(label);
  if (s.trim() === '') throw new Error(`${who}: a label is required`);
  if (s.length > TIP_MAX) throw new Error(`${who}: a tooltip is at most ${TIP_MAX} characters; a sentence belongs in a source card`);
  return s;
}

/**
 * tip(label, { keys }) -> ' data-tip="…"' plus ' data-tip-keys="…"' when
 * there are keys. Throws on an empty label, a label over 60 characters, or a
 * key with a space in it.
 */
export function tip(label, { keys } = {}) {
  const s = needLabel(label, 'tip');
  const k = keyList(keys, 'tip');
  return ` data-tip="${escapeHtml(s)}"` + (k.length ? ` data-tip-keys="${escapeHtml(k.join(' '))}"` : '');
}

/**
 * tipBubble({ label, keys, inline }) -> the drawn bubble: role="tooltip", the
 * label, then one <kbd class="kit-key"> per key. Pure markup; the engine and
 * the specimens draw it. Throws as tip() does.
 */
export function tipBubble({ label, keys, inline = false } = {}) {
  const s = needLabel(label, 'tipBubble');
  const caps = keyCaps(keys);
  return `<div class="kit-tip${inline ? ' kit-tip--inline' : ''}" role="tooltip">`
    + `<span class="kit-tip__label">${escapeHtml(s)}</span>`
    + (caps ? `<span class="kit-tip__keys">${caps}</span>` : '')
    + '</div>';
}

export const STATES = Object.freeze(['label', 'label-and-key']);

const pair = (a, b) => `<div class="kit-tip-row">${a}${b}</div>`;

export const SPECIMENS = Object.freeze([
  Object.freeze({
    state: 'label',
    label: 'A short name for an icon button',
    html: pair(tipBubble({ label: 'Refresh', inline: true }), tipBubble({ label: 'Export this view', inline: true })),
  }),
  Object.freeze({
    state: 'label-and-key',
    label: 'The name and its shortcut, one cap per key',
    html: pair(tipBubble({ label: 'Questions', keys: ['⇧', '⌘', 'K'], inline: true }),
      tipBubble({ label: 'Undo', keys: ['⌘', 'Z'], inline: true })),
  }),
]);
