// components/kit/field.js — K8, the text field, the toggle, the slider and the
// tick row (1.9 Plan B, Task 9; mockups/1.9/design-direction.src.html `.field`,
// `.range`, `.tick`).
//
// Four controls in one module, so every state name carries its control's name
// (ruling R52): field-*, toggle-*, slider-*, tick-*.
//
// MARKUP.
//   textField  <div class="kit-field[ kit-field--error][ kit-field--off]">
//                <label class="kit-field__label" for="{id}">…</label>
//                <input type="{type}" class="kit-field__input" id … autocomplete="off">
//                <p class="kit-field__hint" id="{id}-hint">…</p>
//                <p class="kit-field__error" id="{id}-error"><svg/>…</p></div>
//              The hint and the error are text tied by aria-describedby; an
//              error also sets aria-invalid and is words plus a glyph in the
//              red ink, never colour alone.
//   toggle     <button type="button" class="kit-toggle" role="switch" aria-checked>
//                <span class="kit-toggle__label">…</span>
//                <span class="kit-toggle__track"><span class="kit-toggle__thumb"></span></span></button>
//              `label` is required (an unnamed switch announces as a bare
//              "switch, on"; components/controls.js toggle() keeps the same
//              rule). It is visible text in the button unless `labelHidden`,
//              when it is the aria-label. The thumb travels by CSS when
//              aria-checked changes on the same element; a screen that
//              rebuilds the switch gets the travel from
//              components/kit-seg-carry.js (outside the kit).
//   slider     <div class="kit-slider[ kit-slider--stops]" style="--val: f;">
//                <div class="kit-slider__head"><label for>…</label><output>…</output></div>
//                <input type="range" class="kit-slider__input" …>
//                <ol class="kit-slider__ticks" aria-hidden="true"><li class="kit-slider__tick">…</li>…</ol></div>
//              A native range. With `stops` ([{ label }]) it is min 0,
//              max n-1, step 1, one labelled tick per stop, and aria-valuetext
//              is the current stop's label. `--val` (0..1) is written inline so
//              the fill follows the value by CSS alone at render time; a
//              handler that keeps the slider alive during a drag updates it in
//              place (screens/settings/liveliness.js).
//   tickRow    <label class="kit-tick"><input type="checkbox" class="kit-tick__input" …>
//                <span class="kit-tick__box"><svg/></span><span class="kit-tick__text">…</span>
//                <span class="kit-tick__hint" id="{id}-hint">…</span></label>
//              A real checkbox inside its label; the hint is tied by
//              aria-describedby (so a hint needs an `id`).
//
// Every value is escaped. `dataAttrs` is { name: value }; a name that is not
// lowercase letters, digits and hyphens throws, and data-action is set by
// `action` only. `disabled` sets disabled and drops data-action. The kit adds
// no listeners.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { fmtCount } from '../../lib/passport-format.js';

const DATA_NAME = /^[a-z0-9-]+$/;

function dataAttrsHtml(dataAttrs, who) {
  if (dataAttrs == null) return '';
  let out = '';
  for (const [name, value] of Object.entries(dataAttrs)) {
    if (!DATA_NAME.test(name)) throw new Error(`${who}: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (name === 'action') throw new Error(`${who}: data-action is set by the kit, not through dataAttrs (use action)`);
    if (value == null) continue;
    out += ` data-${name}="${escapeHtml(value)}"`;
  }
  return out;
}

const has = (v) => v != null && String(v).trim() !== '';
const actionAttr = (action, disabled) => (!disabled && has(action) ? ` data-action="${escapeHtml(action)}"` : '');
const withForce = (cls, force) => (force ? `${cls} ${force}` : cls);

const ALERT = '<svg class="kit-field__glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"'
  + ' aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75v3.75M8 11.1v.15"/></svg>';
const CHECK = '<svg class="kit-tick__glyph" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"'
  + ' aria-hidden="true" focusable="false"><path d="M3.5 8.5l3 3 6-7"/></svg>';

// ── textField ───────────────────────────────────────────────────────────────
/** The input types textField draws. */
export const FIELD_TYPES = Object.freeze(['text', 'email', 'password', 'date', 'time']);

const posInt = (v) => typeof v === 'number' && Number.isInteger(v) && v > 0;

function renderField({ id, label, value, placeholder, action, hint, error, disabled, labelHidden, type, dataAttrs, maxlength }, force = '') {
  if (!has(id)) throw new Error('textField: id is required (the label points at it)');
  if (!has(label)) throw new Error('textField: label is required');
  const kind = type == null ? 'text' : type;
  if (!FIELD_TYPES.includes(kind)) throw new Error(`textField: type must be one of ${FIELD_TYPES.join(', ')} (got ${kind})`);
  const sid = escapeHtml(id);
  const described = [];
  if (has(hint)) described.push(`${sid}-hint`);
  if (has(error)) described.push(`${sid}-error`);
  let attrs = ` id="${sid}"`;
  if (value != null && value !== '') attrs += ` value="${escapeHtml(value)}"`;
  if (has(placeholder)) attrs += ` placeholder="${escapeHtml(placeholder)}"`;
  // No autofill hint by default, for every type (1.9 Plan D Task 15,
  // amended): a key field is never offered this Mac's saved passwords.
  attrs += ' autocomplete="off"';
  if (kind === 'email') attrs += ' spellcheck="false"';
  if (posInt(maxlength)) attrs += ` maxlength="${maxlength}"`;
  attrs += actionAttr(action, disabled);
  attrs += dataAttrsHtml(dataAttrs, 'textField');
  if (has(error)) attrs += ' aria-invalid="true"';
  if (described.length) attrs += ` aria-describedby="${described.join(' ')}"`;
  if (disabled) attrs += ' disabled';
  let cls = 'kit-field';
  if (has(error)) cls += ' kit-field--error';
  if (disabled) cls += ' kit-field--off';
  return `<div class="${cls}">`
    + `<label class="kit-field__label${labelHidden ? ' sr-only' : ''}" for="${sid}">${escapeHtml(label)}</label>`
    + `<input type="${kind}" class="${withForce('kit-field__input', force)}"${attrs}>`
    + (has(hint) ? `<p class="kit-field__hint" id="${sid}-hint">${escapeHtml(hint)}</p>` : '')
    + (has(error) ? `<p class="kit-field__error" id="${sid}-error">${ALERT}<span>${escapeHtml(error)}</span></p>` : '')
    + '</div>';
}

/**
 * textField({ id, label, value, placeholder, action, hint, error, disabled,
 *   labelHidden, type = 'text', dataAttrs, maxlength }) -> string
 * `type` is one of FIELD_TYPES. Every field writes autocomplete="off" (no
 * autofill hint by default); an email field also turns spellcheck off.
 * `maxlength` is written when it is a positive integer. `labelHidden` keeps
 * the <label for> for assistive tech only (sr-only). Throws without an id or
 * a label, and on an unknown type.
 */
export function textField({ id, label, value, placeholder, action, hint, error, disabled, labelHidden, type = 'text', dataAttrs, maxlength } = {}) {
  return renderField({ id, label, value, placeholder, action, hint, error, disabled, labelHidden, type, dataAttrs, maxlength });
}

// ── toggle ──────────────────────────────────────────────────────────────────
function renderToggle({ on, label, action, dataAttrs, disabled, labelHidden }, force = '') {
  if (!has(label)) {
    throw new Error('toggle: label is required — a role="switch" must carry an accessible name, or it announces as a bare "switch, on"');
  }
  let attrs = ` role="switch" aria-checked="${on ? 'true' : 'false'}"`;
  if (labelHidden) attrs += ` aria-label="${escapeHtml(label)}"`;
  attrs += actionAttr(action, disabled);
  attrs += dataAttrsHtml(dataAttrs, 'toggle');
  if (disabled) attrs += ' disabled';
  const text = labelHidden ? '' : `<span class="kit-toggle__label">${escapeHtml(label)}</span>`;
  return `<button type="button" class="${withForce('kit-toggle', force)}"${attrs}>${text}`
    + '<span class="kit-toggle__track" aria-hidden="true"><span class="kit-toggle__thumb"></span></span></button>';
}

/**
 * toggle({ on, label, action, dataAttrs, disabled, labelHidden }) -> string
 * Throws without a label.
 */
export function toggle({ on, label, action, dataAttrs, disabled, labelHidden } = {}) {
  return renderToggle({ on, label, action, dataAttrs, disabled, labelHidden });
}

// ── tickRow ─────────────────────────────────────────────────────────────────
function renderTick({ id, checked, label, action, hint, dataAttrs, disabled }, force = '') {
  if (!has(label)) throw new Error('tickRow: label is required');
  if (has(hint) && !has(id)) throw new Error('tickRow: an id is required with a hint (aria-describedby points at it)');
  const sid = has(id) ? escapeHtml(id) : '';
  let attrs = sid ? ` id="${sid}"` : '';
  attrs += actionAttr(action, disabled);
  attrs += dataAttrsHtml(dataAttrs, 'tickRow');
  if (has(hint)) attrs += ` aria-describedby="${sid}-hint"`;
  if (checked) attrs += ' checked';
  if (disabled) attrs += ' disabled';
  return `<label class="kit-tick${disabled ? ' kit-tick--off' : ''}">`
    + `<input type="checkbox" class="${withForce('kit-tick__input', force)}"${attrs}>`
    + `<span class="kit-tick__box" aria-hidden="true">${CHECK}</span>`
    + `<span class="kit-tick__text">${escapeHtml(label)}</span>`
    + (has(hint) ? `<span class="kit-tick__hint" id="${sid}-hint">${escapeHtml(hint)}</span>` : '')
    + '</label>';
}

/**
 * tickRow({ id, checked, label, action, hint, dataAttrs, disabled }) -> string
 * Throws without a label, and on a hint without an id.
 */
export function tickRow({ id, checked, label, action, hint, dataAttrs, disabled } = {}) {
  return renderTick({ id, checked, label, action, hint, dataAttrs, disabled });
}

// ── slider ──────────────────────────────────────────────────────────────────
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d);
// A short decimal for the inline fraction (0.75, not 0.7500000001).
const frac = (f) => String(Math.round(f * 10000) / 10000);

function renderSlider({ id, label, action, min, max, step, value, stops, dataAttrs, disabled, labelHidden }, force = '') {
  if (!has(id)) throw new Error('slider: id is required (the label points at it)');
  if (!has(label)) throw new Error('slider: label is required');
  const withStops = Array.isArray(stops) && stops.length >= 2;
  const lo = withStops ? 0 : num(min, 0);
  const hi = withStops ? stops.length - 1 : num(max, 100);
  const st = withStops ? 1 : num(step, 1);
  const v = Math.min(hi, Math.max(lo, withStops ? Math.round(num(value, 0)) : num(value, lo)));
  const f = hi > lo ? (v - lo) / (hi - lo) : 0;
  const sid = escapeHtml(id);
  // The readout is a printed number, so it goes through the kernel (1,204, a
  // true minus); a stop's words are its label.
  const current = withStops ? String(stops[v].label ?? '') : fmtCount(v);

  let attrs = ` id="${sid}" min="${lo}" max="${hi}" step="${st}" value="${v}"`;
  if (withStops) attrs += ` aria-valuetext="${escapeHtml(current)}"`;
  attrs += actionAttr(action, disabled);
  attrs += dataAttrsHtml(dataAttrs, 'slider');
  if (disabled) attrs += ' disabled';

  const ticks = withStops
    ? `<ol class="kit-slider__ticks" aria-hidden="true">${stops.map((s, i) => `<li class="kit-slider__tick${i === v ? ' is-at' : ''}${i * 2 === stops.length - 1 ? ' is-mid' : ''}" style="--at: ${frac(i / (stops.length - 1))};">${escapeHtml(s.label ?? '')}</li>`).join('')}</ol>`
    : '';
  let cls = 'kit-slider';
  if (withStops) cls += ' kit-slider--stops';
  if (disabled) cls += ' kit-slider--off';
  return `<div class="${cls}" style="--val: ${frac(f)};">`
    + `<div class="kit-slider__head"><label class="kit-slider__label${labelHidden ? ' kit-vh' : ''}" for="${sid}">${escapeHtml(label)}</label>`
    + `<output class="kit-slider__out" for="${sid}">${escapeHtml(current)}</output></div>`
    + `<input type="range" class="${withForce('kit-slider__input', force)}"${attrs}>`
    + ticks
    + '</div>';
}

/**
 * slider({ id, label, action, min, max, step, value, stops, dataAttrs, disabled, labelHidden }) -> string
 * With `stops` ([{ label }], two or more) the range is the stop index. Throws
 * without an id or a label. `labelHidden` (as on toggle) keeps the real
 * `<label for>` but hides it with the kit's .kit-vh rule, for a row that
 * already shows the setting's name; the readout stays visible.
 */
export function slider({ id, label, action, min, max, step, value, stops, dataAttrs, disabled, labelHidden } = {}) {
  return renderSlider({ id, label, action, min, max, step, value, stops, dataAttrs, disabled, labelHidden });
}

// ── states and specimens ────────────────────────────────────────────────────
export const STATES = Object.freeze([
  'field-rest', 'field-hover', 'field-focus', 'field-filled', 'field-error', 'field-off',
  'field-label-hidden', 'field-password', 'field-date',
  'toggle-off', 'toggle-on', 'toggle-hover', 'toggle-pressed', 'toggle-focus', 'toggle-disabled',
  'slider-rest', 'slider-hover', 'slider-pressed', 'slider-focus', 'slider-at-stop', 'slider-off',
  'tick-rest', 'tick-hover', 'tick-pressed', 'tick-checked', 'tick-focus', 'tick-off',
]);

// The Liveliness stops, by hand: liveliness.js builds on this module, so it
// cannot be imported here without a cycle (tests/r19-kit-field.test.js checks
// these words against LIVELINESS_STOPS).
const LIVE_STOPS = Object.freeze(['Instant', 'Fades only', 'Calm', 'Standard', 'Flowing'].map((label) => Object.freeze({ label })));

const stack = (...items) => `<div class="kit-field-stack">${items.join('')}</div>`;

const F = (n, extra = {}, force) => renderField({ id: `kitf-${n}`, label: 'Artist name', placeholder: 'As it shows on Spotify', action: 'kit-rename', ...extra }, force);
const T = (extra = {}, force) => renderToggle({ label: 'Colour-blind safe charts', action: 'kit-toggle', ...extra }, force);
const S = (n, extra = {}, force) => renderSlider({ id: `kits-${n}`, label: 'Glass', action: 'kit-glass', min: 0, max: 100, step: 5, value: 70, ...extra }, force);
const K = (n, extra = {}, force) => renderTick({ id: `kitk-${n}`, label: 'Spotify', action: 'kit-pick', hint: 'All time', ...extra }, force);

function spec(state, label, html) {
  return Object.freeze({ state, label, html });
}

export const SPECIMENS = Object.freeze([
  spec('field-rest', 'An empty field with its label and a hint', F('rest', { hint: 'Shown on every chart' })),
  spec('field-hover', 'The edge steps darker', F('hover', {}, 'is-hover')),
  spec('field-focus', 'An accent edge and a soft halo', F('focus', {}, 'is-focus')),
  spec('field-filled', 'A value typed in', F('filled', { value: 'Juniper Vale' })),
  spec('field-error', 'Words and a glyph, not colour alone', F('error', { value: 'J', error: 'Use at least two letters' })),
  spec('field-off', 'Disabled: sunken, no action', F('off', { value: 'Juniper Vale', disabled: true })),
  spec('field-label-hidden', 'The row names it: the label is there for assistive tech only', F('label-hidden', { labelHidden: true })),
  spec('field-password', 'A key: hidden as typed, and never offered saved passwords', renderField({ id: 'kitf-password', label: 'Team key', type: 'password', action: 'kit-key', value: 'example key' })),
  spec('field-date', 'A day, picked from the system calendar', renderField({ id: 'kitf-date', label: 'Release day', type: 'date', action: 'kit-day', value: '2026-11-20' })),

  spec('toggle-off', 'Off: the thumb at the start', T({ on: false })),
  spec('toggle-on', 'On: the accent track, the thumb at the end', T({ on: true })),
  spec('toggle-hover', 'A tone step on the track', stack(T({ on: false }, 'is-hover'), T({ on: true }, 'is-hover'))),
  spec('toggle-pressed', 'The thumb widens while held', stack(T({ on: false }, 'is-pressed'), T({ on: true }, 'is-pressed'))),
  spec('toggle-focus', 'A ring on the track', T({ on: true }, 'is-focus')),
  spec('toggle-disabled', 'Disabled, on and off', stack(T({ on: true, disabled: true }), T({ on: false, disabled: true }))),

  spec('slider-rest', 'A free value, the fill up to the thumb', S('rest')),
  spec('slider-hover', 'The thumb edge steps darker', S('hover', {}, 'is-hover')),
  spec('slider-pressed', 'The thumb held: an accent edge', S('pressed', {}, 'is-pressed')),
  spec('slider-focus', 'A ring on the thumb', S('focus', {}, 'is-focus')),
  spec('slider-at-stop', 'Liveliness: five named stops, set at the third', renderSlider({ id: 'kits-stop', label: 'Liveliness', action: 'kit-liveliness', stops: LIVE_STOPS, value: 2 })),
  spec('slider-off', 'Disabled: faded, no action', S('off', { disabled: true })),

  spec('tick-rest', 'Not ticked, with a hint', K('rest')),
  spec('tick-hover', 'The ring steps darker', K('hover', {}, 'is-hover')),
  spec('tick-pressed', 'A tone step while held', K('pressed', {}, 'is-pressed')),
  spec('tick-checked', 'Ticked: a green circle and a check', K('checked', { checked: true })),
  spec('tick-focus', 'A ring around the circle', K('focus', { checked: true }, 'is-focus')),
  spec('tick-off', 'Disabled, ticked and not', stack(K('off1', { checked: true, disabled: true }), K('off2', { label: 'Apple Music', hint: '28 days', disabled: true }))),
]);
