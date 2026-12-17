// components/kit/liveliness.js — the Liveliness slider's data (1.9 Plan B,
// F3 / D25; docs/PLAN-1.9.md §5.4).
//
// Liveliness is the motion setting that already ships (profile.js MOTION_IDS:
// calm, standard, flowing, instant, reduced), shown as one slider instead of
// a card of options. The stored values keep their names, so nothing migrates.
// Five stops because five values are stored, ordered from no motion to the
// most. Each value's definition is its html[data-motion] block in
// styles/00-skins.css.
//
// livelinessControl(motionId) draws it (1.9 Plan B, Task 9): the K8 slider
// with these stops and the action `set-liveliness`, whose one handler lives
// in screens/settings/liveliness.js. The Customizer, Settings › Appearance and
// the appearance panel all draw it, each with its own id.
//
// Pure kit module: imports only from components/kit/, no DOM, no app state. A
// caller hands in a stored value it has already read through profile.js's
// normalizeMotionId() (which turns a legacy `lively` into `flowing`);
// anything this module does not know lands on Standard, the default.

import { slider } from './field.js';

export const LIVELINESS_STOPS = Object.freeze([
  Object.freeze({ id: 'instant', label: 'Instant' }),
  Object.freeze({ id: 'reduced', label: 'Fades only' }),
  Object.freeze({ id: 'calm', label: 'Calm' }),
  Object.freeze({ id: 'standard', label: 'Standard' }),
  Object.freeze({ id: 'flowing', label: 'Flowing' }),
]);

const DEFAULT_ID = 'standard';
const LAST = LIVELINESS_STOPS.length - 1;

/** stopIndexFor(motionId) -> 0..4, the slider position of a stored value. */
export function stopIndexFor(motionId) {
  const i = LIVELINESS_STOPS.findIndex((s) => s.id === motionId);
  return i >= 0 ? i : LIVELINESS_STOPS.findIndex((s) => s.id === DEFAULT_ID);
}

/** motionIdAt(index) -> the stored value at a slider position (clamped, rounded). */
export function motionIdAt(index) {
  const n = Number(index);
  const i = Number.isFinite(n) ? Math.min(LAST, Math.max(0, Math.round(n))) : stopIndexFor(DEFAULT_ID);
  return LIVELINESS_STOPS[i].id;
}

export const LIVELINESS_ACTION = 'set-liveliness';

/**
 * livelinessControl(motionId, { id, labelHidden }) -> string. The motion
 * setting as one slider: five labelled stops, aria-valuetext the current
 * stop's words, the action `set-liveliness`. `id` (default 'liveliness') must
 * differ per surface when two can be on screen at once. `labelHidden` is for
 * a row that already says "Liveliness": the slider keeps its real label for
 * assistive tech (.kit-vh) and does not draw the word a second time.
 */
export function livelinessControl(motionId, { id = 'liveliness', labelHidden = false } = {}) {
  return slider({
    id,
    label: 'Liveliness',
    labelHidden,
    action: LIVELINESS_ACTION,
    stops: LIVELINESS_STOPS,
    value: stopIndexFor(motionId),
  });
}
