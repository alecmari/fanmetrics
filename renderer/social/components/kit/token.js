// components/kit/token.js — K3, the chip and token (1.9 Plan B, Task 8b;
// mockups/1.9/design-direction.src.html `.chip`, `.chip.sel`, `.chip .x`,
// `.chip.warn`, `.chip.in`).
//
// A token is a filter or a fact, with an optional remove. With an `action` it
// is a real <button> (a filter you press, with aria-pressed); without one it
// is a <span> (a fact you read: no hover, no press).
//
// MARKUP.
//   plain:      <button|span class="kit-token kit-token--{tone}[ --sel][ --in]">
//                 <span class="kit-token__label">…</span></button|span>
//   removable:  <span class="kit-token kit-token--{tone}[ --sel][ --in] kit-token--removable">
//                 <button|span class="kit-token__main">…label…</button|span>
//                 <button class="kit-token__x" aria-label="Remove <label>">✕</button>
//               </span>
// Buttons never nest: a removable token is a plain wrapper (no role, no tab
// stop, no action) holding the label part and the remove button, and each of
// those takes its own focus ring. The remove button carries removeAction and
// the same dataAttrs as the label part.
//
// TONE is 'neutral' (default), 'warn', 'good' or 'bad'; anything else throws.
// A tone is never the only signal: the label's words carry the meaning.
// SELECTED is the accent (you are here) and, on a token with an action,
// aria-pressed="true" ("false" when it has an action and is not selected).
// ENTERING plays the mockup's arrival once (a small pop over --dur-slow on
// --ease-enter). Without it a token has no entrance: screens rebuild their
// HTML, and an entrance on every render reads as flicker.
//
// Arguments: `label` is required (throws without it) and escaped; `action`,
// `removeAction` and dataAttrs values are escaped. `dataAttrs` is
// { name: value }; a name that is not lowercase letters, digits and hyphens
// throws, and so does `action` (it is an argument), and so does a dataAttrs
// that is not a plain object. A null value writes
// nothing. The kit adds no listeners.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

export const TOKEN_TONES = Object.freeze(['neutral', 'warn', 'good', 'bad']);
const DATA_NAME = /^[a-z0-9-]+$/;

function dataAttrsHtml(dataAttrs) {
  if (dataAttrs == null) return '';
  const proto = typeof dataAttrs === 'object' ? Object.getPrototypeOf(dataAttrs) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    throw new Error('token: dataAttrs must be a plain object of { name: value }');
  }
  let out = '';
  for (const [name, value] of Object.entries(dataAttrs)) {
    if (!DATA_NAME.test(name)) throw new Error(`token: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (name === 'action') throw new Error('token: data-action is set by the kit, not through dataAttrs (use action or removeAction)');
    if (value == null) continue;
    out += ` data-${name}="${escapeHtml(value)}"`;
  }
  return out;
}

const X = '<svg class="kit-token__glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"'
  + ' aria-hidden="true" focusable="false"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

const withForce = (cls, force) => (force ? `${cls} ${force}` : cls);

// The one renderer. `force` holds the kit page's forcing classes ({ root,
// main, x }); it is not part of the API.
function render({ label, action, removeAction, dataAttrs, tone, selected, entering }, force = {}) {
  if (label == null || String(label) === '') throw new Error('token: label is required');
  const t = tone == null ? 'neutral' : tone;
  if (!TOKEN_TONES.includes(t)) throw new Error(`token: unknown tone "${t}" (one of ${TOKEN_TONES.join(', ')})`);
  const data = dataAttrsHtml(dataAttrs);
  const text = `<span class="kit-token__label">${escapeHtml(label)}</span>`;
  const pressable = action != null && action !== '';
  const press = pressable ? ` data-action="${escapeHtml(action)}"${data} aria-pressed="${selected ? 'true' : 'false'}"` : '';
  const removable = removeAction != null && removeAction !== '';

  let cls = `kit-token kit-token--${t}`;
  if (selected) cls += ' kit-token--sel';
  if (entering) cls += ' kit-token--in';

  if (!removable) {
    const c = withForce(cls, force.root);
    return pressable
      ? `<button type="button" class="${c}"${press}>${text}</button>`
      : `<span class="${c}">${text}</span>`;
  }

  const main = pressable
    ? `<button type="button" class="${withForce('kit-token__main', force.main)}"${press}>${text}</button>`
    : `<span class="kit-token__main">${text}</span>`;
  const x = `<button type="button" class="${withForce('kit-token__x', force.x)}" data-action="${escapeHtml(removeAction)}"${data}`
    + ` aria-label="Remove ${escapeHtml(label)}">${X}</button>`;
  return `<span class="${withForce(`${cls} kit-token--removable`, force.root)}">${main}${x}</span>`;
}

/**
 * token({ label, action, removeAction, dataAttrs, tone, selected, entering }) -> string
 * See the header. Throws without a label, on an unknown tone, and on a bad
 * dataAttrs name.
 */
export function token({ label, action, removeAction, dataAttrs, tone, selected, entering } = {}) {
  return render({ label, action, removeAction, dataAttrs, tone, selected, entering });
}

export const STATES = Object.freeze(['rest', 'hover', 'pressed', 'focus', 'removable', 'selected']);

// ── Specimens ───────────────────────────────────────────────────────────────
const row = (...items) => `<div class="kit-token-row">${items.join('')}</div>`;
const f = (label, extra = {}, force) => render({ label, action: 'kit-filter', ...extra }, force);

function spec(state, label, html) {
  return Object.freeze({ state, label, html });
}

export const SPECIMENS = Object.freeze([
  spec('rest', 'A filter, a fact and the three tones', row(
    f('Instagram'),
    render({ label: 'Last 28 days' }),
    render({ label: 'Needs a look', tone: 'warn' }),
    render({ label: 'Captured', tone: 'good' }),
    render({ label: 'Capture failed', tone: 'bad' }),
  )),
  spec('hover', 'A step in tone, on a token you can press', row(
    f('Instagram', {}, { root: 'is-hover' }),
    f('Spotify', { selected: true }, { root: 'is-hover' }),
  )),
  spec('pressed', 'A deeper tone while held, no bounce', row(
    f('Instagram', {}, { root: 'is-pressed' }),
    f('Spotify', { selected: true }, { root: 'is-pressed' }),
  )),
  spec('focus', 'A ring on each button', row(
    f('Instagram', {}, { root: 'is-focus' }),
    render({ label: 'Since release', removeAction: 'kit-remove' }, { x: 'is-focus' }),
  )),
  spec('removable', 'Plain and selected, one pops in', row(
    render({ label: 'Since release', removeAction: 'kit-remove' }),
    f('Spotify', { removeAction: 'kit-remove', selected: true, entering: true }),
  )),
  spec('selected', 'The accent beside one not chosen', row(
    f('Spotify', { selected: true }),
    f('TikTok'),
  )),
]);
