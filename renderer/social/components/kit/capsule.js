// components/kit/capsule.js — K21, the live capsule (1.9 Plan B, Task 16;
// mockups/1.9/design-direction.src.html `.capsule`, "one shape for every
// running job").
//
//   liveCapsule({ id, kind, ring, title, detail, action, done, open, face }) -> string
//   capsuleLabel({ title, ring, done }) -> the face's name ("Capturing, 12 of 19")
//   capsuleSay({ title, done }) -> the line the slot's live node speaks (no digits)
//   capsuleTick() -> the done tick (core/capsules.js swaps it in)
//
// `kind`: 'capture' | 'sync' | 'export' | 'import' | 'backup' (CAPSULE_KINDS);
// `ring`: { value, total } or null. `open` is this kit's addition (the state
// core/capsules.js keeps); `face` ('hover' | 'pressed' | 'focus') forces a
// look of the face for the kit page only. The brief's signature is otherwise
// unchanged. A capsule has no disabled state: it is there only while its job
// runs, and pressing it only opens or closes its detail.
//
// CLOSED it is one pill on the inverse plane: the ring (K9's progressArc at
// 18 px), a short title, and the count ("12 of 19", the digits drawn with
// K13's rollMarkup so core/capsules.js can roll them with rollTo). All of it
// is one button (`data-action="capsule-toggle"`, aria-expanded,
// aria-controls) named by capsuleLabel, "Capturing, 12 of 19"; the face's own
// words and digits are aria-hidden so a screen reader hears the name once.
// The name is also its tip (K tooltip, the title alone past 60 characters),
// so the narrow ring-only form still says it to the eye.
// `ring: null` (no progress at all) draws the kind icon, still, and no count
// ("Syncing, working"): no arc turns through a run that has no count (1.9
// Plan D Task 15). A ring with a value and no stated total draws the unknown
// arc and the count ("12 done"). `done: true` swaps the ring for the tick
// (drawn in once); a done capsule's title is its done words ("Exported") and
// is its whole name.
//
// THE PRESS. `kit-capsule__btn` is on the face so components/materialize.js
// marks it pressed (data-pressing; it marks buttons whose class has "btn"):
// the app's global `:active:not([data-pressing])` rule keeps an unmarked
// button flat, and the capsule squeezes like every kit control.
//
// OPEN (a press, or Enter / Space on the button: it is a real button) the
// same capsule shows `.kit-capsule__more` under it: the kind's icon and the
// title, the `detail`, and one `action` drawn with K1's button() (sm, plain;
// `action` is { label, action, dataAttrs }). Closed, that part is `inert`.
// The partial grows it from the pill's corner by transform and opacity only.
//
// WHAT IT SAYS (R114). The capsule carries no spoken line of its own. The
// top bar's slot is a named group, and one visually hidden status node in it
// is the only live region: core/capsules.js writes capsuleSay's line there
// when a capsule enters ("Capturing started") and when it is done (its done
// title as it is, "Exported"), never on a tick. The line has no digits, so
// nothing a screen reader finds can contradict the face's current count.
//
// ICONS. Each kind has one, drawn here on the 16 grid at 1.6 with round caps
// and joins (the icon rule; this file has a row in ICON-AUDIT-2026-11.md).
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { fmtCount } from '../../lib/passport-format.js';
import { progressArc, progressParts } from './progress.js';
import { rollMarkup } from './roll.js';
import { button } from './button.js';
import { tip, TIP_MAX } from './tooltip.js';

// "import" in double quotes: the kit purity scan (tests/helpers/kit-purity.js)
// would read a single-quoted 'import', ' as a bare import specifier.
export const CAPSULE_KINDS = Object.freeze(['capture', 'sync', 'export', "import", 'backup']);

export const CAPSULE_TOGGLE_ACTION = 'capsule-toggle';

const SVG = (d) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** The kind icons, on the 16 grid. */
export const CAPSULE_ICONS = Object.freeze({
  // A viewfinder: four corners round a point.
  capture: SVG('<path d="M2.5 5.5V4A1.5 1.5 0 0 1 4 2.5h1.5M10.5 2.5H12A1.5 1.5 0 0 1 13.5 4v1.5M13.5 10.5V12a1.5 1.5 0 0 1-1.5 1.5h-1.5M5.5 13.5H4A1.5 1.5 0 0 1 2.5 12v-1.5"/><circle cx="8" cy="8" r="2"/>'),
  // Two arrows chasing round.
  sync: SVG('<path d="M12.5 6A4.75 4.75 0 0 0 4 4.5L2.5 6M2.5 3v3h3M3.5 10A4.75 4.75 0 0 0 12 11.5l1.5-1.5M13.5 13v-3h-3"/>'),
  // Out of the tray.
  export: SVG('<path d="M8 9.5v-7M5.5 5 8 2.5 10.5 5M2.5 9.5v2A2 2 0 0 0 4.5 13.5h7a2 2 0 0 0 2-2v-2"/>'),
  // Into the tray.
  import: SVG('<path d="M8 2.5v7M5.5 7 8 9.5 10.5 7M2.5 9.5v2A2 2 0 0 0 4.5 13.5h7a2 2 0 0 0 2-2v-2"/>'),
  // A box with its lid.
  backup: SVG('<path d="M2.5 3.5h11v3h-11zM3.5 6.5v5.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V6.5M6.5 9h3"/>'),
});

const TICK = '<svg class="kit-capsule__tick" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5l2.5 2.5L12 5.5" pathLength="1"/></svg>';

/** capsuleTick() -> the done tick, drawn in once. */
export function capsuleTick() { return TICK; }

/**
 * capsuleStill(kind) -> the kind icon, still, for the ring slot of a job
 * that has no progress at all (`ring: null`, 1.9 Plan D Task 15): no turning
 * arc loops through a run that has no count. A ring with a value and an
 * unknown total keeps K9's arc.
 */
export function capsuleStill(kind) {
  return `<span class="kit-capsule__still" data-kind="${escapeHtml(kind)}">${CAPSULE_ICONS[kind] || ''}</span>`;
}

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** The state words: "12 of 19", "12 done", "working" or "done". */
export function capsuleState({ ring, done } = {}) {
  if (done) return 'done';
  const parts = progressParts(ring || {});
  if (!ring || parts.value === null) return 'working';
  return parts.known ? `${fmtCount(parts.value)} of ${fmtCount(parts.total)}` : `${fmtCount(parts.value)} done`;
}

/** capsuleLabel({ title, ring, done }) -> the face's name: "Capturing, 12 of 19"; done, the title alone. */
export function capsuleLabel({ title, ring, done } = {}) {
  const name = text(title) || 'Working';
  return done ? name : `${name}, ${capsuleState({ ring, done })}`;
}

/**
 * capsuleTip({ title, ring, done }) -> the face's tip: its name
 * (capsuleLabel), or the title alone when the name is over the tooltip's
 * 60 characters. The render and core/capsules.js patch() both use it, so the
 * tip follows every tick and the done words.
 */
export function capsuleTip(m = {}) {
  const label = capsuleLabel(m);
  return label.length > TIP_MAX ? (text(m.title) || 'Working').slice(0, TIP_MAX) : label;
}

/** capsuleSay({ title, done }) -> the live line, no digits: "Capturing started"; done, the title as it is. */
export function capsuleSay({ title, done } = {}) {
  const name = text(title) || 'Working';
  return done ? name : `${name} started`;
}

/** The key the live line is written on: 'started' or 'done'. A tick or a new title changes neither. */
export function capsuleSayKey({ done } = {}) {
  return done ? 'done' : 'started';
}

export const CAPSULE_FACES = Object.freeze(['hover', 'pressed', 'focus']);

/** The count on the face: rolled digits and " of 19", or nothing. */
export function capsuleCount(ring) {
  const parts = progressParts(ring || {});
  if (!ring || parts.value === null) return '';
  return rollMarkup(parts.value) + (parts.known ? `<span class="kit-capsule__of">of ${escapeHtml(fmtCount(parts.total))}</span>` : '');
}

/** liveCapsule({ id, kind, ring, title, detail, action, done, open }) -> string. See the header. */
export function liveCapsule({ id, kind, ring = null, title, detail, action, done = false, open = false, face = null } = {}) {
  const cid = text(id);
  if (!cid) throw new Error('liveCapsule: id is required');
  if (!CAPSULE_KINDS.includes(kind)) throw new Error(`liveCapsule: kind must be one of ${CAPSULE_KINDS.join(', ')} (got ${kind})`);
  if (face !== null && !CAPSULE_FACES.includes(face)) throw new Error(`liveCapsule: face must be one of ${CAPSULE_FACES.join(', ')} (got ${face})`);
  const name = text(title) || 'Working';
  const label = capsuleLabel({ title: name, ring, done });
  const moreId = `${cid}-more`;
  const cls = `kit-capsule kit-capsule--${kind}${open ? ' is-open' : ''}${done ? ' is-done' : ''}`;
  const count = done ? '' : capsuleCount(ring);
  const act = action && text(action.label) && text(action.action)
    ? button({ label: action.label, action: action.action, kind: 'plain', size: 'sm', dataAttrs: action.dataAttrs })
    : '';
  const det = text(detail);
  return `<div class="${cls}" data-capsule-id="${escapeHtml(cid)}">`
    + `<button type="button" class="kit-capsule__face kit-capsule__btn${face ? ` is-${face}` : ''}" data-action="${CAPSULE_TOGGLE_ACTION}" data-capsule-id="${escapeHtml(cid)}"`
    + ` aria-expanded="${open ? 'true' : 'false'}" aria-controls="${escapeHtml(moreId)}" aria-label="${escapeHtml(label)}"${tip(capsuleTip({ title: name, ring, done }))}>`
    + '<span class="kit-capsule__in" aria-hidden="true">'
    + `<span class="kit-capsule__ring">${done ? TICK : (ring == null ? capsuleStill(kind) : progressArc(ring))}</span>`
    + `<span class="kit-capsule__title">${escapeHtml(name)}</span>`
    + `<span class="kit-capsule__n">${count}</span>`
    + '</span></button>'
    + `<div class="kit-capsule__more" id="${escapeHtml(moreId)}"${open ? '' : ' inert'}>`
    + `<div class="kit-capsule__head"><span class="kit-capsule__icon">${CAPSULE_ICONS[kind]}</span>`
    + `<span class="kit-capsule__name">${escapeHtml(name)}</span></div>`
    + (det ? `<p class="kit-capsule__detail">${escapeHtml(det)}</p>` : '')
    + (act ? `<div class="kit-capsule__act">${act}</div>` : '')
    + '</div></div>';
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['closed', 'open', 'done', 'two-at-once', 'no-ring']);

const spec = (state, label, html) => Object.freeze({ state, label, html });
const stage = (html, cls = '') => `<div class="kit-capsule-spec${cls}">${html}</div>`;
// The kit page's open specimen shows focus on the panel's button (where Tab
// lands): K1's own forcing class, added to the markup button() drew.
const focusAct = (html) => html.replace('<button type="button" class="kit-btn ', '<button type="button" class="kit-btn is-focus ');
const CAPTURE = {
  kind: 'capture', title: 'Capturing', ring: { value: 12, total: 19 },
  detail: 'Juniper Vale · Apple Music next',
  action: { label: 'Open capture', action: 'route', dataAttrs: { route: 'capture' } },
};

export const SPECIMENS = Object.freeze([
  spec('closed', 'At rest, hover, pressed and focus: the ring, a short title and the count',
    stage(liveCapsule({ id: 'kit-cap-closed', ...CAPTURE })
      + liveCapsule({ id: 'kit-cap-hover', ...CAPTURE, face: 'hover' })
      + liveCapsule({ id: 'kit-cap-pressed', ...CAPTURE, face: 'pressed' })
      + liveCapsule({ id: 'kit-cap-focus', ...CAPTURE, face: 'focus' }))),
  spec('open', 'Open: the detail and one action, focus on the action',
    stage(focusAct(liveCapsule({ id: 'kit-cap-open', ...CAPTURE, open: true })), ' kit-capsule-spec--open')),
  spec('done', 'Done: the tick for two seconds, then it goes',
    stage(liveCapsule({ id: 'kit-cap-done', kind: 'export', title: 'Exported', ring: { value: 4, total: 4 }, done: true }))),
  spec('two-at-once', 'Two at once; a third waits its turn',
    stage(liveCapsule({ id: 'kit-cap-a', ...CAPTURE })
      + liveCapsule({ id: 'kit-cap-b', kind: 'sync', title: 'Syncing', ring: null }))),
  spec('no-ring', 'No progress at all: the kind icon, still, and no turning arc',
    stage(liveCapsule({ id: 'kit-cap-noring', kind: "import", title: 'Importing', ring: null }))),
]);
