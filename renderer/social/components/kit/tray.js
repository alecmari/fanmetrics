// components/kit/tray.js — K16, the tray and the card (1.9 Plan B, Task 6;
// docs/PLAN-1.9.md §5.3; mockups/1.9/design-direction.src.html "nested
// surfaces").
//
// Two planes do the work of depth, not shadows. The TRAY is the recessed
// plane (--sf-sunken): it carries the label and, on the right of its head,
// any actions. The CARD is the raised plane (--sf-raised) inside it, and holds
// the content. The radii nest: tray --r-tray outside, card --r-card inside,
// --tray-pad between them (20 − 6 = 14). `inverse: true` puts a card on the
// other theme's plane (--inv); it is the one loud surface, so a screen shows
// at most one per tray.
//
// A tray never sits inside a card: card() throws when its body holds one.
// `label`, `id` and `cls` are escaped; `body` and `actions` are HTML the
// caller built and pass through untouched.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

export const TRAY_CLASS = 'kit-tray';
export const CARD_CLASS = 'kit-card';

// A tray at any depth of the markup: the tray's root class as a whole class
// name (kit-tray__label and friends do not count).
const HAS_TRAY = /class="(?:[^"]*\s)?kit-tray(?=[\s"])/;
// A card at the root of the markup, whichever element it is.
const CARD_ROOT = /^\s*<(?:div|section|article) class="kit-card(?=[\s"])/;

const extra = (cls) => (cls ? ` ${escapeHtml(cls)}` : '');

/** The elements a card may be. */
export const CARD_TAGS = Object.freeze(['div', 'section', 'article']);

// The attribute names a caller may pass to card() or tray().
const ATTR_NAME = /^(?:data-[a-z0-9-]+|aria-[a-z]+|id|role|tabindex|draggable)$/;

const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

// attrsHtml(owner, attrs, refused) -> ' name="value"…' in insertion order.
// `null`/`undefined` leave an attribute out; `false` is written as "false".
// A name outside the allow-list, or one the owner writes itself, throws.
function attrsHtml(owner, attrs, refused = []) {
  if (attrs == null) return '';
  if (!isPlainObject(attrs)) throw new Error(`${owner}(): attrs must be a plain object`);
  let out = '';
  for (const [name, value] of Object.entries(attrs)) {
    if (refused.includes(name) || !ATTR_NAME.test(name)) {
      throw new Error(`${owner}(): attribute "${name}" is not allowed`);
    }
    if (value == null) continue;
    out += ` ${name}="${escapeHtml(value)}"`;
  }
  return out;
}

/**
 * tray({ id, label, actions, body, cls, attrs }) -> string
 * The head is left out when there is neither a label nor actions. `attrs`
 * (data-*, aria-*, role, tabindex, draggable) are written after the label
 * link; class, id and aria-labelledby are the tray's own and are refused.
 */
export function tray({ id, label, actions, body, cls, attrs } = {}) {
  const more = attrsHtml('tray', attrs, ['class', 'id', 'aria-labelledby']);
  const hasId = id != null && id !== '';
  const idAttr = hasId ? ` id="${escapeHtml(id)}"` : '';
  const labelled = hasId && label ? ` aria-labelledby="${escapeHtml(`${id}-label`)}"` : '';
  const labelHtml = label
    ? `<span class="kit-tray__label"${hasId ? ` id="${escapeHtml(`${id}-label`)}"` : ''}>${escapeHtml(label)}</span>`
    : '';
  const actionsHtml = actions ? `<div class="kit-tray__actions">${actions}</div>` : '';
  const head = labelHtml || actionsHtml ? `<header class="kit-tray__head">${labelHtml}${actionsHtml}</header>` : '';
  return `<section class="${TRAY_CLASS}${extra(cls)}"${idAttr}${labelled}${more}>${head}<div class="kit-tray__body">${body ?? ''}</div></section>`;
}

/**
 * card({ body, cls, inverse, attrs, tag = 'div' }) -> string
 * `tag` is div, section or article; `attrs` (data-*, aria-*, id, role,
 * tabindex, draggable) are written after the class. Throws when `body` holds
 * a tray.
 */
export function card({ body, cls, inverse, attrs, tag = 'div' } = {}) {
  if (!CARD_TAGS.includes(tag)) throw new Error('card(): tag must be div, section or article');
  const more = attrsHtml('card', attrs);
  const inner = body ?? '';
  if (HAS_TRAY.test(String(inner))) throw new Error('card(): a tray never sits inside a card');
  const inv = inverse ? ' kit-card--inv' : '';
  return `<${tag} class="${CARD_CLASS}${inv}${extra(cls)}"${more}>${inner}</${tag}>`;
}

/** isCard(html) -> true when the markup is a card at its root. */
export function isCard(html) {
  return CARD_ROOT.test(String(html ?? ''));
}

export const STATES = Object.freeze(['rest', 'inverse', 'framed']);

// The tray itself is on show as every tray of the kit page; these are its
// card's two planes, and a card that is its own region.
export const SPECIMENS = Object.freeze([
  Object.freeze({
    state: 'rest',
    label: 'Content on the raised card',
    html: card({ body: 'The label sits on the tray. The content sits on this card, one step above it.' }),
  }),
  Object.freeze({
    state: 'inverse',
    label: 'The one loud surface',
    html: card({ inverse: true, body: 'The one thing that matters most on a screen gets the other theme’s plane.' }),
  }),
  Object.freeze({
    state: 'framed',
    label: 'A card that is its own region',
    html: card({ tag: 'section', attrs: { 'aria-label': 'Framed card' }, body: 'A section card names itself, so a screen can use it as a region.' }),
  }),
]);
