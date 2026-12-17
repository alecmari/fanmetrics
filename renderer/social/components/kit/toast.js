// components/kit/toast.js — K10, the toast with a countdown line (1.9 Plan B,
// Task 13; mockups/1.9/design-direction.src.html "Undo").
//
// A toast is a short line of plain words on the inverse plane (--inv, ink
// --inv-text), 40px tall, with the kind's glyph at its start and, when it
// carries one, an action (a small kit button, "Undo") at its end. Four kinds:
// info, success, warn and error. Each has its own glyph as well as its tone,
// and error is the only red.
//
// THE COUNTDOWN. `countdown: true` draws one line along the toast's foot that
// empties over the toast's duration: a transform (scaleX 1 → 0 from the start
// edge), linear, over `--toast-ms`, which is written inline on the toast as
// `--toast-ms: <durationMs>ms`. It reports the time left; it is not a
// transition between states, which is why its duration is not one of the five
// speeds. It runs once and never loops. Under Fades only, Instant and macOS
// Reduce Motion the line is not drawn and the seconds left show as text
// ("8 s"); core/toast.js updates that text once a second. Both the line and
// the seconds are aria-hidden: the live region reads the words once.
//
// Arguments: `text` is plain text and is escaped; `action` is
// { label, action, dataAttrs?, icon? } and is drawn with the kit button
// (button(), size sm, kind plain), so its label is escaped there; `icon` is
// HTML. `cls` adds escaped classes to the root (core/toast.js passes the glass
// content-layer class). An unknown kind throws; core/toast.js maps every kind
// it ever accepted onto these four before it calls this.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';
import { button } from './button.js';

export const TOAST_KINDS = Object.freeze(['info', 'success', 'warn', 'error']);

// On the 16 grid with a 1.6 stroke, round caps and joins (the app's icon
// set, ruling R77; Task 15): the stroke lives on the root.
const svg = (body) => `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;

// One glyph per kind (circle-i, check, triangle-!, circle-×).
const GLYPHS = Object.freeze({
  info: svg(`<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v4"/><circle cx="8" cy="4.9" r="0.95" fill="currentColor" stroke="none"/>`),
  success: svg(`<path class="kit-toast__tick" d="M3.5 8.5l3 3 6-7" pathLength="1"/>`),
  warn: svg(`<path d="M8 2.25l6.25 11H1.75z"/><path d="M8 6.5v3.25"/><circle cx="8" cy="11.6" r="0.9" fill="currentColor" stroke="none"/>`),
  error: svg(`<circle cx="8" cy="8" r="6.25"/><path d="M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5"/>`),
});

/** The undo arrow, for an Undo action's `icon`. */
export const UNDO_ICON = svg(`<path d="M5.5 3.5L2.75 6.25 5.5 9"/><path d="M3 6.25h6.5a3.5 3.5 0 0 1 0 7H8"/>`);

/** secondsText(n) -> "n s", the seconds left as the toast writes them. */
export function secondsText(n) {
  return `${Math.max(0, Math.round(Number(n) || 0))} s`;
}

const msOf = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * toast({ kind, text, action, countdown, durationMs, secondsLeft, cls }) -> string
 * kind 'info' | 'success' | 'warn' | 'error' (default 'info'). With
 * `countdown` and a positive `durationMs` it draws the line and the seconds;
 * `secondsLeft` defaults to the whole duration, rounded up.
 */
export function toast({ kind = 'info', text = '', action = null, countdown = false, durationMs, secondsLeft, cls } = {}) {
  if (!TOAST_KINDS.includes(kind)) throw new Error(`toast: unknown kind "${kind}" (one of ${TOAST_KINDS.join(', ')})`);
  const ms = msOf(durationMs);
  const counting = !!countdown && ms > 0;
  const left = secondsLeft == null ? Math.ceil(ms / 1000) : Number(secondsLeft);
  const extra = cls ? ` ${escapeHtml(cls)}` : '';
  let attrs = ` data-kind="${kind}"`;
  if (counting) {
    const frac = Math.min(1, Math.max(0, (left * 1000) / ms));
    attrs += ` style="--toast-ms: ${ms}ms; --toast-left: ${Number(frac.toFixed(3))}"`;
  }
  const act = action && action.label != null && String(action.label).trim()
    ? button({ label: action.label, icon: action.icon, kind: 'plain', size: 'sm', action: action.action, dataAttrs: action.dataAttrs })
    : '';
  return `<div class="kit-toast kit-toast--${kind}${counting ? ' kit-toast--count' : ''}${extra}"${attrs}>`
    + `<span class="kit-toast__glyph" aria-hidden="true">${GLYPHS[kind]}</span>`
    + `<span class="kit-toast__text">${escapeHtml(text == null ? '' : String(text))}</span>`
    + (counting ? `<span class="kit-toast__secs" aria-hidden="true">${secondsText(left)}</span>` : '')
    + act
    + (counting ? '<span class="kit-toast__line" aria-hidden="true"></span>' : '')
    + '</div>';
}

export const STATES = Object.freeze(['info', 'success', 'warn', 'error', 'with-action', 'countdown', 'countdown-reduced', 'action-focus']);

// The kit page shows each state at rest: is-held holds a counting line part
// spent, is-reduced shows the Reduce Motion face, is-focus the button's ring.
const force = (html, cls) => html.replace('class="kit-toast ', `class="kit-toast ${cls} `);
const focusBtn = (html) => html.replace('class="kit-btn kit-btn--plain kit-btn--sm"', 'class="kit-btn kit-btn--plain kit-btn--sm is-focus"');
const UNDO = Object.freeze({ label: 'Undo', action: 'kit-toast-undo', icon: UNDO_ICON });

export const SPECIMENS = Object.freeze([
  Object.freeze({ state: 'info', label: 'A plain note', html: toast({ kind: 'info', text: 'Already refreshing TikTok.' }) }),
  Object.freeze({ state: 'success', label: 'Done, with a tick that draws once', html: toast({ kind: 'success', text: 'View saved.' }) }),
  Object.freeze({ state: 'warn', label: 'Needs you, in amber', html: toast({ kind: 'warn', text: 'Instagram needs you to sign in again.' }) }),
  Object.freeze({ state: 'error', label: 'Broken, the only red', html: toast({ kind: 'error', text: 'Couldn’t save — nothing changed.' }) }),
  Object.freeze({ state: 'with-action', label: 'An action at the end', html: toast({ kind: 'error', text: 'Couldn’t merge — nothing changed.', action: { label: 'Retry', action: 'kit-toast-retry' } }) }),
  Object.freeze({
    state: 'countdown',
    label: 'The line empties over the toast’s time',
    html: force(toast({ kind: 'success', text: 'Post hidden from totals.', action: UNDO, countdown: true, durationMs: 10000, secondsLeft: 6 }), 'is-held'),
  }),
  Object.freeze({
    state: 'countdown-reduced',
    label: 'With motion off, the seconds left',
    html: force(toast({ kind: 'success', text: 'Post hidden from totals.', action: UNDO, countdown: true, durationMs: 10000, secondsLeft: 8 }), 'is-reduced'),
  }),
  Object.freeze({
    state: 'action-focus',
    label: 'Undo reached by the tab key, with its ring',
    html: focusBtn(toast({ kind: 'success', text: 'Grouped 3 uploads.', action: UNDO })),
  }),
]);
