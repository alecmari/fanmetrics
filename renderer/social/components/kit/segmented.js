// components/kit/segmented.js — K2, the segmented control with one sliding
// pill (1.9 Plan B, Task 8a; mockups/1.9/design-direction.src.html `.seg`,
// `.seg-pill` and the "Range" specimen `kitSeg`).
//
// For a choice of views (a range, a figure, a layout), two to five options.
// Never main navigation: the sidebar and the settings rail are not segments.
//
// MARKUP. A `role="tablist"` .kit-seg holding exactly one decorative
// .kit-seg-pill (aria-hidden) and one real <button role="tab"> per option
// with aria-selected, a roving tabindex (0 on the selected tab, -1 on the
// rest), data-action, data-value and the option's dataAttrs. The group carries
// `--seg-i` (the selected index) and `--seg-n` (the count) inline.
// If no option matches `current`, nothing is selected, the first tab takes
// the tab stop, --seg-i is -1 and the pill is not drawn.
//
// LAYOUT (ruling R46). The tabs are equal columns sized by the widest label;
// the pill is one column wide and placed by --seg-i in CSS alone (a translate
// by a multiple of its own width), so it slides over --dur when --seg-i
// changes on the same element. A screen that rebuilds the control from a
// string gets the slide from components/kit-seg-carry.js (outside the kit).
//
// KEYS (ruling R45). components/xtabs-keys.js acts inside
// `.kit-seg[role="tablist"]`: arrows, Home and End move focus and wrap;
// Enter and Space activate, which a real button already does.
//
// Arguments: `label`, `value`, `action`, `ariaLabel` and dataAttrs values are
// escaped. `icon` is markup (an inline SVG drawing with currentColor) and goes
// through as is. `dataAttrs` is { name: value }; a name that is not lowercase
// letters, digits and hyphens throws, and so do `action` and `value` (they are
// arguments). `disabled` draws the off state: every tab disabled with no
// data-action, the group aria-disabled. The kit adds no listeners.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

const SIZES = Object.freeze(['md', 'sm']);
const DATA_NAME = /^[a-z0-9-]+$/;
const RESERVED = Object.freeze(['action', 'value']);

function dataAttrsHtml(dataAttrs) {
  if (dataAttrs == null) return '';
  let out = '';
  for (const [name, value] of Object.entries(dataAttrs)) {
    if (!DATA_NAME.test(name)) throw new Error(`segmented: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (RESERVED.includes(name)) throw new Error(`segmented: data-${name} is set by the kit, not through dataAttrs (use the ${name} argument)`);
    if (value == null) continue;
    out += ` data-${name}="${escapeHtml(value)}"`;
  }
  return out;
}

// The one renderer. `force` is a forcing class for the kit page's specimens
// (on the tab at `forceAt`); it is not part of the API.
function render({ action, options, current, ariaLabel, size, disabled }, { force = '', forceAt = -1 } = {}) {
  if (!Array.isArray(options) || options.length < 2 || options.length > 5) {
    throw new Error('segmented: options must hold two to five entries');
  }
  const sz = size == null ? 'md' : size;
  if (!SIZES.includes(sz)) throw new Error(`segmented: unknown size "${sz}" (one of ${SIZES.join(', ')})`);
  const cur = current == null ? null : String(current);
  const selected = cur == null ? -1 : options.findIndex((o) => String(o.value ?? '') === cur);
  const stop = selected === -1 ? 0 : selected;
  const act = !disabled && action != null && action !== '' ? ` data-action="${escapeHtml(action)}"` : '';

  const tabs = options.map((opt, i) => {
    const cls = `kit-seg-tab${i === forceAt && force ? ` ${force}` : ''}`;
    const icon = opt.icon ? `<span class="kit-seg-icon" aria-hidden="true">${opt.icon}</span>` : '';
    return `<button type="button" class="${cls}" role="tab" aria-selected="${i === selected}" tabindex="${i === stop ? 0 : -1}"`
      + `${disabled ? ' disabled' : ''}${act} data-value="${escapeHtml(opt.value ?? '')}"${dataAttrsHtml(opt.dataAttrs)}>`
      + `${icon}<span class="kit-seg-label">${escapeHtml(opt.label ?? '')}</span></button>`;
  }).join('');

  // ariaLabel may be missing only because controls.js's older segmented()
  // wrapper has none to give; every new call (and every specimen) names it.
  const label = ariaLabel != null && ariaLabel !== '' ? ` aria-label="${escapeHtml(ariaLabel)}"` : '';
  const off = disabled ? ' aria-disabled="true"' : '';
  const pill = selected === -1 ? '' : '<span class="kit-seg-pill" aria-hidden="true"></span>';
  return `<div class="kit-seg kit-seg--${sz}" role="tablist"${label}${off} style="--seg-i: ${selected}; --seg-n: ${options.length};">`
    + `${pill}${tabs}</div>`;
}

/**
 * segmented({ action, options, current, ariaLabel, size, disabled }) -> string
 * options: [{ value, label, icon?, dataAttrs? }], two to five entries (else it
 * throws). size 'md' (default, --ctl-h) | 'sm' (--ctl-h-sm). See the header.
 */
export function segmented({ action, options, current, ariaLabel, size, disabled } = {}) {
  return render({ action, options, current, ariaLabel, size, disabled });
}

export const STATES = Object.freeze(['rest', 'hover', 'pressed', 'focus', 'second-selected', 'off']);

// ── Specimens ───────────────────────────────────────────────────────────────
const GRID = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
  + '<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/>'
  + '<rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/></svg>';
const LIST = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M2.5 4h11M2.5 8h11M2.5 12h11"/></svg>';

const RANGE = Object.freeze([
  { value: '7', label: '7 days' },
  { value: '28', label: '28 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
]);
const SHOW = Object.freeze([
  { value: 'releases', label: 'Releases' },
  { value: 'posts', label: 'Posts' },
  { value: 'audience', label: 'Audience' },
]);
const LAYOUT = Object.freeze([
  { value: 'grid', label: 'Grid', icon: GRID },
  { value: 'list', label: 'List', icon: LIST },
]);

const range = (current, extra = {}, force = {}) => render({ action: 'kit-range', options: RANGE, current, ariaLabel: 'Range', ...extra }, force);
const stack = (...items) => `<div class="kit-seg-stack">${items.join('')}</div>`;

function spec(state, label, html) {
  return Object.freeze({ state, label, html });
}

export const SPECIMENS = Object.freeze([
  spec('rest', 'Two sizes, with and without icons', stack(
    range('7'),
    render({ action: 'kit-show', options: SHOW, current: 'releases', ariaLabel: 'Show', size: 'sm' }),
    render({ action: 'kit-layout', options: LAYOUT, current: 'grid', ariaLabel: 'Layout' }),
  )),
  spec('hover', 'A step up in ink, no fill', stack(
    range('7', {}, { force: 'is-hover', forceAt: 1 }),
    render({ action: 'kit-show', options: SHOW, current: 'releases', ariaLabel: 'Show', size: 'sm' }, { force: 'is-hover', forceAt: 1 }),
  )),
  spec('pressed', 'Full ink while held, no bounce', stack(
    range('7', {}, { force: 'is-pressed', forceAt: 1 }),
    render({ action: 'kit-show', options: SHOW, current: 'releases', ariaLabel: 'Show', size: 'sm' }, { force: 'is-pressed', forceAt: 1 }),
  )),
  spec('focus', 'A two pixel accent ring on the tab', range('7', {}, { force: 'is-focus', forceAt: 0 })),
  spec('second-selected', 'The pill one column along', stack(
    range('28'),
    render({ action: 'kit-layout', options: LAYOUT, current: 'list', ariaLabel: 'Layout', size: 'sm' }),
  )),
  spec('off', 'Disabled, with no action', range('7', { disabled: true })),
]);
