// components/kit/button.js — K1, the button and the icon button (1.9 Plan B,
// Task 7; mockups/1.9/design-direction.src.html "One button, six states" and
// "Action button").
//
// Four kinds: primary (the accent: "you can press this", one per surface),
// plain (the raised control), quiet (no plate until hover) and danger (the
// only kind that is ever red at rest). Two sizes: md is --ctl-h (32px), sm is
// --ctl-h-sm (26px). Hover is a tone change only; pressing shrinks the button
// to .97 over --dur-micro and it springs back on --spring-press (the press
// return in 25-shell-motion.css, which every [data-pressing] control shares);
// focus is a 2px accent ring at a 2px offset. The forcing classes .is-hover,
// .is-pressed and .is-focus show those looks at rest (the kit page).
//
// Arguments: `label` and `title` are escaped. `icon` is HTML markup the caller
// passes (an inline SVG that draws with currentColor) and goes through as is.
// `dataAttrs` is { name: value }, written as data-<name>="<escaped value>"; a
// name that is not lowercase letters, digits and hyphens throws, and so does
// `action` (use the `action` argument). A disabled button has `disabled` and no
// data-action. `offFocusable` (1.9 Task 20, ruling R124) draws the same off
// look with aria-disabled="true" instead of `disabled`: still no data-action
// (a press, Enter or Space does nothing), but it stays in the Tab order and
// takes hover, so a tip can say what it is and why it is off.
//
// THE MORPH BUTTON — the button is the progress and the receipt.
// morphButton() draws it idle, with data-morph="idle". The kit adds no
// listeners and no timers; a screen's delegated handler does the morph:
//
//   on click of [data-action="export"][data-morph="idle"]:
//     btn.dataset.morph = 'working';
//     btn.setAttribute('aria-busy', 'true');
//     btn.innerHTML = morphState('working', 'Exporting');
//   when the work ends:
//     btn.removeAttribute('aria-busy');
//     btn.dataset.morph = ok ? 'done' : 'failed';
//     btn.innerHTML = morphState(ok ? 'done' : 'failed', ok ? 'Exported' : 'Not exported');
//   after MORPH_DONE_MS (done only):
//     btn.dataset.morph = 'idle';
//     btn.innerHTML = morphState('idle', 'Export report');
//
// While data-morph is "working" the handler ignores clicks. `failed` stays
// until the next press: it is a result, not a state of the pointer, and the
// only place a button that is not kind danger turns red. The working spinner
// is the one loop the kit allows and runs only while work is in flight; on
// Fades only, Instant and macOS Reduce Motion it stands still (a still arc
// with the word). The done tick draws in once over --dur; where motion is off
// it is simply there.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

const KINDS = Object.freeze(['primary', 'plain', 'quiet', 'danger']);
const SIZES = Object.freeze(['md', 'sm']);
const MORPH_STATES = Object.freeze(['idle', 'working', 'done', 'failed']);
/** How long a morph button shows `done` before its handler returns it to idle. */
export const MORPH_DONE_MS = 2000;

const DATA_NAME = /^[a-z0-9-]+$/;

// The morph glyphs, drawn with currentColor (the partial colours them).
// Every glyph is on the 16 grid with a 1.6 stroke, round caps and joins
// (the app's icon set, ruling R77; Task 15).
const SPIN = '<svg class="kit-btn__spin" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<circle class="kit-btn__spin-track" cx="8" cy="8" r="6"/>'
  + '<path d="M8 2a6 6 0 0 1 6 6"/></svg>';
const TICK = '<svg class="kit-btn__tick" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<path d="M3.5 8.5l3 3 6-7" pathLength="1"/></svg>';
const FAIL = '<svg class="kit-btn__fail" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<circle cx="8" cy="8" r="6.25"/>'
  + '<path d="M8 4.75v4"/>'
  + '<circle cx="8" cy="11.25" r="1" fill="currentColor" stroke="none"/></svg>';

function pick(value, allowed, fallback, what) {
  const v = value == null ? fallback : value;
  if (!allowed.includes(v)) throw new Error(`button: unknown ${what} "${v}" (one of ${allowed.join(', ')})`);
  return v;
}

function dataAttrsHtml(dataAttrs, reserved) {
  if (dataAttrs == null) return '';
  let out = '';
  for (const [name, value] of Object.entries(dataAttrs)) {
    if (!DATA_NAME.test(name)) throw new Error(`button: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (reserved.includes(name)) throw new Error(`button: data-${name} is set by the kit, not through dataAttrs (use the ${name} argument)`);
    if (value == null) continue;
    out += ` data-${name}="${escapeHtml(value)}"`;
  }
  return out;
}

const labelHtml = (text) => `<span class="kit-btn__label">${escapeHtml(text)}</span>`;
const iconHtml = (icon) => (icon ? `<span class="kit-btn__icon" aria-hidden="true">${icon}</span>` : '');

// The one renderer behind all three. `force` is a forcing class for the kit
// page's specimens; `morph` is a morph state; neither is part of the API.
function render(opts, { iconOnly = false, morph = null, force = '' } = {}) {
  const { label, icon, action, dataAttrs, disabled, title, offFocusable, ariaLabel, pressed } = opts;
  const kind = pick(opts.kind, KINDS, 'plain', 'kind');
  const size = pick(opts.size, SIZES, 'md', 'size');
  const text = label == null ? '' : String(label);
  if (!text.trim()) {
    throw new Error(iconOnly ? 'iconButton: label is required (it becomes aria-label)' : 'button: label is required (use iconButton for an icon alone)');
  }
  if (iconOnly && !(icon != null && String(icon).trim())) throw new Error('iconButton: icon is required (an inline SVG)');
  if (pressed != null && morph) throw new Error('button: a pressed toggle does not morph');
  const cls = `kit-btn kit-btn--${kind} kit-btn--${size}${iconOnly ? ' kit-btn--icon' : ''}${morph ? ' kit-btn--morph' : ''}${force ? ` ${force}` : ''}`;
  let attrs = '';
  if (iconOnly) attrs += ` aria-label="${escapeHtml(text)}"`;
  else if (ariaLabel != null && String(ariaLabel).trim() !== '') attrs += ` aria-label="${escapeHtml(ariaLabel)}"`;
  if (title != null && title !== '') attrs += ` title="${escapeHtml(title)}"`;
  if (disabled && offFocusable) attrs += ' aria-disabled="true"';
  else if (disabled) attrs += ' disabled';
  else if (action != null && action !== '') attrs += ` data-action="${escapeHtml(action)}"`;
  if (pressed === true || pressed === false) attrs += ` aria-pressed="${pressed ? 'true' : 'false'}"`;
  if (morph) attrs += ` data-morph="${morph}"`;
  if (morph === 'working') attrs += ' aria-busy="true"';
  attrs += dataAttrsHtml(dataAttrs, morph ? ['action', 'morph'] : ['action']);
  let inner;
  if (morph) inner = morphState(morph, text);
  else if (iconOnly) inner = iconHtml(icon);
  else inner = iconHtml(icon) + labelHtml(text);
  return `<button type="button" class="${cls}"${attrs}>${inner}</button>`;
}

/**
 * button({ label, icon, kind, size, action, dataAttrs, disabled, title, offFocusable, ariaLabel, pressed }) -> string
 * kind 'primary' | 'plain' | 'quiet' | 'danger' (default 'plain'); size 'md' | 'sm'
 * (default 'md'). Throws without a label, or on an unknown kind or size.
 * offFocusable with disabled: aria-disabled="true" in place of `disabled`.
 * `ariaLabel` writes aria-label (a fuller name); the visible label stays.
 * `pressed` true | false writes aria-pressed (a toggle); null or missing
 * writes nothing.
 */
export function button({ label, icon, kind, size, action, dataAttrs, disabled, title, offFocusable, ariaLabel, pressed } = {}) {
  return render({ label, icon, kind, size, action, dataAttrs, disabled, title, offFocusable, ariaLabel, pressed });
}

/**
 * iconButton({ icon, label, kind, size, action, dataAttrs, disabled }) -> string
 * A square button with a glyph only. `label` is required and becomes aria-label.
 */
export function iconButton({ icon, label, kind, size, action, dataAttrs, disabled } = {}) {
  return render({ label, icon, kind, size, action, dataAttrs, disabled }, { iconOnly: true });
}

/**
 * morphButton({ label, action, kind, dataAttrs }) -> string
 * An md button drawn idle, with data-morph="idle" for the handler (see the header).
 */
export function morphButton({ label, action, kind, dataAttrs } = {}) {
  return render({ label, action, kind, dataAttrs }, { morph: 'idle' });
}

/**
 * morphState(state, text) -> string
 * The inner HTML of a morph button in 'idle' | 'working' | 'done' | 'failed';
 * `text` is escaped. Throws on any other state.
 */
export function morphState(state, text) {
  if (!MORPH_STATES.includes(state)) throw new Error(`morphState: unknown state "${state}" (one of ${MORPH_STATES.join(', ')})`);
  const glyph = { idle: '', working: SPIN, done: TICK, failed: FAIL }[state];
  return glyph + labelHtml(text);
}

export const STATES = Object.freeze(['rest', 'hover', 'pressed', 'focus', 'working', 'done', 'failed', 'off']);

// ── Specimens: each state is a row of all four kinds in that state ─────────
const PLUS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3.5v9M3.5 8h9"/></svg>';
const MORE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 8h.01M8 8h.01M12.5 8h.01"/></svg>';

const SAMPLE = Object.freeze({
  primary: { label: 'Save view', icon: PLUS, words: ['Save view', 'Saving', 'Saved', 'Not saved'] },
  plain: { label: 'Send', words: ['Send', 'Sending', 'Sent', 'Not sent'] },
  quiet: { label: 'Sync', words: ['Sync', 'Syncing', 'Synced', 'Not synced'] },
  danger: { label: 'Delete', words: ['Delete', 'Deleting', 'Deleted', 'Not deleted'] },
});

const row = (html) => `<div class="kit-btn-row">${html}</div>`;
const rows = (...r) => `<div class="kit-btn-rows">${r.join('')}</div>`;

function kindsRow({ size = 'md', force = '', disabled = false } = {}) {
  return row(KINDS.map((kind) => render({
    kind, size, label: SAMPLE[kind].label, icon: SAMPLE[kind].icon, action: `kit-${kind}`, disabled,
  }, { force })).join(''));
}
const icon = (kind, size, { force = '', disabled = false } = {}) => render({
  kind, size, icon: kind === 'quiet' ? MORE : PLUS, label: kind === 'quiet' ? 'More' : 'Add', action: 'kit-icon', disabled,
}, { iconOnly: true, force });

function morphRow(state) {
  const i = MORPH_STATES.indexOf(state);
  return row(KINDS.map((kind) => render({ kind, label: SAMPLE[kind].words[i], action: `kit-${kind}` }, { morph: state })).join(''));
}

function spec(state, label, html) {
  return Object.freeze({ state, label, html });
}

export const SPECIMENS = Object.freeze([
  spec('rest', 'Four kinds, two sizes, icon only', rows(
    kindsRow(),
    row(KINDS.map((kind) => render({ kind, size: 'sm', label: SAMPLE[kind].label, action: `kit-${kind}` })).join('')),
    row(icon('plain', 'md') + icon('quiet', 'md') + icon('plain', 'sm') + icon('quiet', 'sm')),
  )),
  spec('hover', 'A change of tone only', kindsRow({ force: 'is-hover' })),
  spec('pressed', 'Shrinks, then springs back', kindsRow({ force: 'is-pressed' })),
  spec('focus', 'A two pixel accent ring', rows(
    kindsRow({ force: 'is-focus' }),
    row(icon('plain', 'md', { force: 'is-focus' })),
  )),
  spec('working', 'Spinner and word, marked busy', morphRow('working')),
  spec('done', 'Tick and word, then back to rest', morphRow('done')),
  spec('failed', 'A result, in the red ink', morphRow('failed')),
  spec('off', 'Disabled, with no action', rows(
    kindsRow({ disabled: true }),
    row(icon('plain', 'md', { disabled: true })),
  )),
]);
