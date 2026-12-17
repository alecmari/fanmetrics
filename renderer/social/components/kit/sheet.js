// components/kit/sheet.js — K11, the sheet and the modal (1.9 Plan B, Task 10).
//
// Markup only. A SHEET is for a task or a detail: it comes in from the right
// (default) or the bottom, with a head (title and close), a body and an
// optional foot of buttons. A MODAL is for a decision, two or three actions in
// its foot. A SCRIM is the dimmed backdrop a caller mounts either one in.
//
//   sheet({ id, title, body, foot, side, closeAction }) -> string
//   modal({ id, title, body, actions, closable, closeAction }) -> string
//   scrim({ id, body, inline, action }) -> string
//
// Both dialogs carry role="dialog", aria-modal="true" and aria-labelledby
// pointing at their title (the title is the name once; no aria-label beside
// it). A modal with no title (the confirm dialog with a message only) is
// labelled by its body. The close button is the kit's icon button with the
// accessible name "Close" and a delegated data-action (`closeAction`, default
// `kit-overlay-close`); `closable: false` leaves it out of a modal whose
// actions already say Cancel. THE CALLER MUST SUPPLY `closeAction`: nothing
// registers a handler for the default `kit-overlay-close` (it is only a
// placeholder that keeps the kit page's still specimens well formed), so a
// sheet or modal mounted with the default draws a Close button that does
// nothing. Every real caller passes its own action (screens/kit/live.js) or
// `closable: false` (core/toast.js confirmModal).
//
// Behaviour is not here. Escape, the Tab trap and focus return are the one
// focus stack (core/focus-layers.js): whoever mounts a sheet or a modal pushes
// a layer for it. Entrances are CSS animations that run when the element is
// mounted; the kit adds no listeners.
//
// A body scrolls when it is taller than the dialog; it carries
// data-scroll-preserve="<id>-body", so a repaint under an open sheet keeps its
// place (render()'s scroll pass, tests/scroll-reset-census.test.js).
//
// `id` and `title` are escaped; `body`, `foot` and `actions` are HTML the
// caller built and pass through untouched. Pure kit module: imports only from
// components/kit/.

import { escapeHtml } from './_html.js';
import { button, iconButton } from './button.js';
import { card } from './tray.js';

export const SHEET_SIDES = Object.freeze(['right', 'bottom']);
export const OVERLAY_CLOSE_ACTION = 'kit-overlay-close';

const CLOSE_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"'
  + ' aria-hidden="true" focusable="false"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>';

function closeButton(action) {
  return iconButton({ icon: CLOSE_ICON, label: 'Close', kind: 'quiet', size: 'sm', action: action || OVERLAY_CLOSE_ACTION });
}

function needId(id, who) {
  if (id == null || String(id).trim() === '') throw new Error(`${who}: id is required (its title is named by it)`);
  return escapeHtml(id);
}

/**
 * sheet({ id, title, body, foot, side, closeAction }) -> string
 * `side`: 'right' (default) | 'bottom'. Throws without an id or a title, or on
 * an unknown side.
 */
export function sheet({ id, title, body, foot, side, closeAction } = {}) {
  const sid = needId(id, 'sheet');
  if (title == null || String(title).trim() === '') throw new Error('sheet: title is required');
  const s = side == null ? 'right' : side;
  if (!SHEET_SIDES.includes(s)) throw new Error(`sheet: unknown side "${s}" (one of ${SHEET_SIDES.join(', ')})`);
  const hasFoot = foot != null && foot !== '';
  return `<section class="kit-sheet kit-sheet--${s}${hasFoot ? ' kit-sheet--with-foot' : ''}" id="${sid}"`
    + ` role="dialog" aria-modal="true" aria-labelledby="${sid}-title">`
    + `<header class="kit-sheet__head"><h2 class="kit-sheet__title" id="${sid}-title">${escapeHtml(title)}</h2>`
    + `${closeButton(closeAction)}</header>`
    + `<div class="kit-sheet__body" data-scroll-preserve="${sid}-body">${body ?? ''}</div>`
    + (hasFoot ? `<footer class="kit-sheet__foot">${foot}</footer>` : '')
    + '</section>';
}

/**
 * modal({ id, title, body, actions, closable = true, closeAction }) -> string
 * Throws without an id. Without a title the dialog is labelled by its body.
 */
export function modal({ id, title, body, actions, closable = true, closeAction } = {}) {
  const mid = needId(id, 'modal');
  const hasTitle = title != null && String(title).trim() !== '';
  const labelId = hasTitle ? `${mid}-title` : `${mid}-body`;
  const titleHtml = hasTitle ? `<h2 class="kit-modal__title" id="${mid}-title">${escapeHtml(title)}</h2>` : '';
  const closeHtml = closable ? closeButton(closeAction) : '';
  const head = titleHtml || closeHtml ? `<header class="kit-modal__head">${titleHtml}${closeHtml}</header>` : '';
  const hasActions = actions != null && actions !== '';
  return `<div class="kit-modal" id="${mid}" role="dialog" aria-modal="true" aria-labelledby="${labelId}">`
    + head
    + `<div class="kit-modal__body" id="${mid}-body" data-scroll-preserve="${mid}-body">${body ?? ''}</div>`
    + (hasActions ? `<footer class="kit-modal__foot">${actions}</footer>` : '')
    + '</div>';
}

/**
 * scrim({ id, body, inline, action }) -> string
 * The dimmed backdrop: a veil (aria-hidden; `action` makes a click on it a
 * delegated close) and the dialog drawn over it. Fixed to the viewport in
 * real use; `inline: true` contains it in a framed box (the kit page).
 */
export function scrim({ id, body, inline, action } = {}) {
  const idAttr = id != null && id !== '' ? ` id="${escapeHtml(id)}"` : '';
  const act = action != null && action !== '' ? ` data-action="${escapeHtml(action)}"` : '';
  return `<div class="kit-scrim${inline ? ' kit-scrim--inline' : ''}"${idAttr}>`
    + `<div class="kit-scrim__veil" aria-hidden="true"${act}></div>${body ?? ''}</div>`;
}

export const STATES = Object.freeze(['open', 'no-title', 'with-foot', 'focus']);

// ── specimens ───────────────────────────────────────────────────────────────
// On the kit page an overlay cannot cover the page: each one is drawn inside
// an inline scrim, a framed box of fixed height, two to a row.

const frame = (body) => scrim({ inline: true, body });
const pair = (a, b) => `<div class="kit-sheet-pair">${a}${b}</div>`;
const text = (t) => `<p class="kit-modal__text">${escapeHtml(t)}</p>`;
// The page sets every specimen on a card, and a tray never sits inside a
// card, so the detail here is cards only.
const detail = () => card({ body: 'Streams are up on four of five sources.' })
  + card({ body: 'The fifth has no reading for Tuesday.' });
const decision = (id) => modal({
  id,
  title: 'Leave without saving?',
  body: text('Your changes to this view are not saved yet.'),
  actions: button({ label: 'Keep editing', kind: 'plain', action: 'kit-noop' })
    + button({ label: 'Leave', kind: 'primary', action: 'kit-noop' }),
});
const saveFoot = () => button({ label: 'Cancel', kind: 'plain', action: 'kit-noop' })
  + button({ label: 'Save note', kind: 'primary', action: 'kit-noop' });

// The kit page shows the close button's focus ring at rest with the forcing
// class every kit control answers to.
const forceFocus = (html) => html.replace('class="kit-btn kit-btn--quiet kit-btn--sm kit-btn--icon"',
  'class="kit-btn kit-btn--quiet kit-btn--sm kit-btn--icon is-focus"');

export const SPECIMENS = Object.freeze([
  Object.freeze({
    state: 'open',
    label: 'A decision in a modal, a detail in a sheet from the right',
    html: pair(
      frame(decision('kitsp-open-modal')),
      frame(sheet({ id: 'kitsp-open-sheet', title: 'Release details', body: detail() })),
    ),
  }),
  Object.freeze({
    state: 'no-title',
    label: 'A question with no title and no close button, labelled by its message',
    html: pair(
      frame(modal({
        id: 'kitsp-notitle-modal',
        body: text('Remove this note from the release? You can add it again later.'),
        actions: button({ label: 'Cancel', kind: 'plain', action: 'kit-noop' })
          + button({ label: 'Remove', kind: 'danger', action: 'kit-noop' }),
        closable: false,
      })),
      '',
    ),
  }),
  Object.freeze({
    state: 'with-foot',
    label: 'A sheet with its buttons in a foot, and a sheet from the bottom',
    html: pair(
      frame(sheet({ id: 'kitsp-foot-sheet', title: 'Add a note', body: text('The note stays on this Mac.'), foot: saveFoot() })),
      frame(sheet({ id: 'kitsp-foot-bottom', title: 'Add a note', side: 'bottom', body: text('The note stays on this Mac.'), foot: saveFoot() })),
    ),
  }),
  Object.freeze({
    state: 'focus',
    label: 'Keyboard focus on the close button',
    html: pair(
      frame(forceFocus(sheet({ id: 'kitsp-focus-sheet', title: 'Release details', body: detail() }))),
      '',
    ),
  }),
]);
