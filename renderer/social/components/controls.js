// components/controls.js — shared form/control primitives.
//
// One home for the chip, segmented rail, toggle, checkbox, radio, and select
// markup the screens use. Every dropdown across the app uses `select()` which
// now delegates to the custom dropdown engine (dropdown.js) — a visible
// button+menu backed by a visually-hidden real <select> state carrier.
// Segmented rail controls (group/scale/format) use `segmented()`.
//
// Pure string functions, no DOM. Labels/values are escaped. `dataAttrs` is raw
// markup (the caller assembles `data-*` pairs) matching the existing
// convention in settings-shell.js's settingToggle.
import { escapeHtml } from '../lib.js';
import { selectWidget } from './dropdown.js';
import { icon } from '../icons.js';
import { segmented as kitSegmented } from './kit/segmented.js';
import { token as kitToken } from './kit/token.js';

// `settingToggle` already lives in views/settings-shell.js and is imported from
// there by the settings views. Re-export it through this module so new code can
// pull it from the canonical controls home WITHOUT changing the existing import
// site (settings-shell.js stays the source of truth; this is an alias).
export { settingToggle } from '../views/settings-shell.js';

// Build a `data-<key>="<value>"` run from a plain object. Values are escaped.
function _attrsFromObject(dataAttrs) {
  if (!dataAttrs || typeof dataAttrs !== 'object') return '';
  return Object.entries(dataAttrs)
    .map(([k, v]) => ` data-${escapeHtml(k)}="${escapeHtml(v == null ? '' : String(v))}"`)
    .join('');
}

// Filter chip. 1.9 Plan B, Task 8b (ruling R44): a wrapper over the K3 kit
// token (components/kit/token.js), so every caller takes the kit look: a real
// button with aria-pressed when it has an action, a span fact when it has
// none. `dataAttrs` is an object of extra `data-*` pairs (e.g.
// `{ platform: 'instagram' }` → `data-platform="instagram"`).
// chip(text, { active, action, dataAttrs }) returns exactly
// kit.token({ label: text, action, dataAttrs, selected: active }).
// Ruling R55: the wrapper never throws on a live screen. The kit requires a
// label and refuses a dataAttrs name that is not lowercase letters, digits and
// hyphens (or is `action`); the old helper drew both. For those inputs it
// draws the old `.chip` markup exactly as before (_legacyChip below). Plan D
// retires that path when it moves the importers to the kit. The old `.chip`
// CSS stays.
export function chip(text, { active = false, action = '', dataAttrs } = {}) {
  if (text == null || String(text) === '' || !_kitTakesDataAttrs(dataAttrs)) {
    return _legacyChip(text, { active, action, dataAttrs });
  }
  return kitToken({ label: text, action, dataAttrs, selected: active });
}

const _KIT_DATA_NAME = /^[a-z0-9-]+$/;
// The kit validates dataAttrs names (lowercase letters, digits, hyphens; not
// `action`, nor `value` for the segmented control) and throws otherwise.
function _kitTakesDataAttrs(dataAttrs, reserved = ['action']) {
  if (dataAttrs == null) return true;
  if (typeof dataAttrs !== 'object') return false;
  return Object.keys(dataAttrs).every((k) => _KIT_DATA_NAME.test(k) && !reserved.includes(k));
}

// The pre-1.9 `.chip` filter button, byte for byte. Kept only for inputs the
// kit does not take (see above); Plan D retires it.
function _legacyChip(text, { active = false, action = '', dataAttrs } = {}) {
  const act = action ? ` data-action="${escapeHtml(action)}"` : '';
  return `<button class="chip ${active ? 'active' : ''}"${act}${_attrsFromObject(dataAttrs)}>${escapeHtml(text)}</button>`;
}

// Segmented control. 1.9 Plan B, Task 8a (ruling R44): a wrapper over the K2
// kit control (components/kit/segmented.js), so every caller takes the kit
// look: a role="tablist" with one sliding pill and real role="tab" buttons
// (aria-selected, roving tabindex). `options` is [{ label, value, dataAttrs?,
// icon? }], two to five entries (the kit throws outside that).
// segmented(a, options, x) returns exactly
// kit.segmented({ action: a, options, current: x }) for options without
// icons. The old `.segmented` / `.seg` CSS stays for the hand-built controls
// that still use it.
//
// S5-FIX-1 (live-qa #1): `icon` is an ICON NAME (string) looked up through the
// house icon() helper — the wrapper renders the <svg> itself and hands the
// markup to the kit, never raw markup from the caller. An unknown name gives
// no icon. `label` is ALWAYS escaped (by the kit) regardless of whether an
// icon is present, so a hostile label string can never inject markup.
// Ruling R55 (Task 8a fix round 1): the wrapper never throws on a live
// screen. The kit control takes two to five options and throws outside that;
// some callers build options from data (screens/music/release/geo-section.js,
// the geo source switch), and the old helper drew any count. So a count
// outside two to five draws the old `.segmented` markup exactly as before
// (_legacySegmented below). Plan D retires that path when it moves the
// importers to the kit.
export function segmented(action, options, current) {
  const list = Array.isArray(options) ? options : [];
  if (list.length < 2 || list.length > 5 || !list.every(_kitTakesOption)) return _legacySegmented(action, list, current);
  const opts = list.map((opt) => {
    if (!opt || !opt.icon) return opt;
    const svg = icon(opt.icon, { size: 13 });
    return { ...opt, icon: svg || undefined };
  });
  return kitSegmented({ action, options: opts, current });
}

// The kit validates dataAttrs names (lowercase letters, digits, hyphens; not
// `action` or `value`) and throws otherwise; the old helper wrote any name
// escaped. An option the kit would refuse keeps the old markup (R55), so the
// wrapper still never throws.
function _kitTakesOption(opt) {
  if (!opt || typeof opt !== 'object') return false;
  return _kitTakesDataAttrs(opt.dataAttrs, ['action', 'value']);
}

// The pre-1.9 segmented rail, byte for byte (`.segmented` role="group" of
// `.seg` buttons with `.active` and aria-pressed; `icon` an ICON NAME through
// the house icon()). Kept only for counts the kit does not take (see above);
// Plan D retires it. Its CSS in 00-base.css stays.
function _legacySegmented(action, options, current) {
  const segs = (options || []).map((opt) => {
    const isActive = String(opt.value) === String(current);
    const activeCls = isActive ? ' active' : '';
    const iconHtml = opt.icon ? icon(opt.icon, { size: 13 }) : '';
    return `<button class="seg${activeCls}" data-action="${escapeHtml(action)}" data-value="${escapeHtml(opt.value == null ? '' : String(opt.value))}" aria-pressed="${isActive ? 'true' : 'false'}"${_attrsFromObject(opt.dataAttrs)}>${iconHtml}${escapeHtml(opt.label)}</button>`;
  }).join('');
  return `<div class="segmented" role="group">${segs}</div>`;
}

// `.toggle` switch. Mirrors settingToggle's markup but takes an options bag.
//
// WAVE-4 LIVE-QA (bug 5, axe CRITICAL) — `label` IS REQUIRED, and its absence
// throws rather than degrading. This helper used to emit
//
//     <button class="toggle" role="switch" aria-checked="false">
//       <span class="knob"></span>
//     </button>
//
// whose only child is a decorative span, so it had NO accessible name at all:
// axe flagged every instance under `button-name`, and a screen reader
// announced four different settings as the identical "switch, off". The row
// label sat right beside it in the DOM and was never wired to it.
//
// WHY A THROW AND NOT A FALLBACK. views/settings-shell.js's settingToggle()
// has taken a name since it was written, so the house pattern already is
// "a switch carries its label". A default like `label = 'Toggle'` would let a
// new call site ship an unnamed-in-practice control that passes axe, which is
// worse than the bug this fixes — the point is that a switch nobody can name
// is a switch nobody should be rendering. Every call site is a literal in this
// repo, so the throw is a build-and-test-time error, never a user-facing one.
export function toggle(on, { action = '', label = '', dataAttrs } = {}) {
  const name = String(label == null ? '' : label).trim();
  if (!name) {
    throw new TypeError(
      'toggle(): a role="switch" must carry an accessible name — pass `label` with the '
      + 'row label this switch operates. Rendering it unnamed is an axe CRITICAL '
      + '(button-name) and announces as a bare "switch, on".',
    );
  }
  const act = action ? ` data-action="${escapeHtml(action)}"` : '';
  return `<button class="toggle ${on ? 'on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}"`
    + ` aria-label="${escapeHtml(name)}"${act}${_attrsFromObject(dataAttrs)}><span class="knob"></span></button>`;
}

// `.checkbox` control. `checked` drives the `.on` class + aria-checked.
export function checkbox(checked, { action = '', label = '', dataAttrs } = {}) {
  const act = action ? ` data-action="${escapeHtml(action)}"` : '';
  const lab = label ? `<span class="checkbox-label">${escapeHtml(label)}</span>` : '';
  return `<button class="checkbox ${checked ? 'on' : ''}" role="checkbox" aria-checked="${checked ? 'true' : 'false'}"${act}${_attrsFromObject(dataAttrs)}><span class="box"></span>${lab}</button>`;
}

// `.radio` control. `selected` drives the `.on` class + aria-checked.
export function radio(selected, { action = '', label = '', value, dataAttrs } = {}) {
  const act = action ? ` data-action="${escapeHtml(action)}"` : '';
  const val = value != null ? ` data-value="${escapeHtml(String(value))}"` : '';
  const lab = label ? `<span class="radio-label">${escapeHtml(label)}</span>` : '';
  return `<button class="radio ${selected ? 'on' : ''}" role="radio" aria-checked="${selected ? 'true' : 'false'}"${act}${val}${_attrsFromObject(dataAttrs)}><span class="dot"></span>${lab}</button>`;
}

// Custom dropdown widget — replaces the old native <select class="sa-select">.
//
// Produces a .sa-select-wrap.sa-dd-wrap containing:
//   - a visually-hidden real <select class="sa-select-hidden"> (same data-action,
//     options, selected value) as the value/event carrier, so all existing
//     document-level 'change' delegation in app.js fires exactly as before.
//   - a visible .sa-dd-btn + .sa-dd-menu for the custom UI.
//
// `options` is [{ value, label }]. `current` is the selected value.
// Opts: `ariaLabel`, `dataAttrs` (object), `size` ('sm'), `disabled` (bool),
// `searchable` (bool — adds a type-to-filter input at the top of the menu).
export function select(action, options, current, { ariaLabel = '', dataAttrs, size, disabled = false, searchable = false } = {}) {
  return selectWidget(action, options, current, { ariaLabel, dataAttrs, size, disabled, searchable });
}
