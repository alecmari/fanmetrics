// components/kit/progress.js — K9, the progress ring, the bar and the step
// tracker (1.9 Plan B, Task 16; mockups/1.9/design-direction.src.html
// `.ringbox`, `.cap-ring` and `.steps`).
//
//   progressRing({ value, total, size, label }) -> string
//   progressArc({ value, total } | null) -> string   (the bare arc; the live
//                                                    capsule draws with it)
//   progressBar({ value, total, label, next }) -> string
//   stepTracker({ steps, current }) -> string
//
// THE RING is one circle drawn as a dash on a 100-long path (pathLength), so
// the arc is `--ring-p` (0 to 100, written inline) and the partial turns it
// into stroke-dashoffset, which moves over --dur-chart when the value
// changes. The svg is on the 16 grid at the icon stroke (the icon rule):
// at 104 px that is the mockup's heavy ring, at 18 px the capsule's thin one.
// Sizes: RING_SIZES = [18, 40, 104]. At 104 the numbers sit inside ("12" big,
// " / 19" small, as the mockup's `.ring-n`); at 18 and 40 they sit beside.
//   · role="progressbar", aria-valuemin="0", aria-valuenow, aria-valuemax,
//     aria-valuetext ("12 of 19") and aria-label from `label` (default
//     "Progress"). The visible numbers are hidden from assistive tech: the
//     values say the same thing once.
//   · A value above its total clamps the arc (and aria-valuenow, which must
//     sit inside the range) and still prints the true numbers ("21 / 19",
//     aria-valuetext "21 of 19").
//   · A total of 0 is a stated total (R116): "0 / 0", an empty ring, no
//     turning arc. Only a missing or non-numeric total (null, undefined,
//     NaN, '', 'abc') is "not stated"; a negative total is not a count of
//     anything and is read as not stated too.
//   · `total: null` (or missing): the total is not stated. The arc is a
//     quarter that turns (the one loop in the kit's progress, stopped under
//     Fades only, Instant and macOS Reduce Motion, where it stands still),
//     the text is "7 done, total not stated" beside the 18 and 40 rings and
//     on the bar (the aria words); inside the 104 ring "done" does not fit,
//     so it is the big "7" over "total not stated". There is no
//     aria-valuenow, no aria-valuemax and no percentage anywhere.
//   · A missing value is the gap mark (K13's gapMark), never 0; zero is an
//     empty ring (`is-empty`: no arc, no stray round cap).
//   · No percentage is ever printed: a count of a count says more.
//
// THE BAR: the same roles, the label and "3 / 4" over a track, and `next`
// (the words for what happens next) under it. The fill is a scaleX of
// `--bar-f` (0 to 1) from the start edge, never an animated width. With the
// total not stated the track is hatched and nothing is filled.
//
// THE STEP TRACKER is an ordered list. Each step tells its state by shape as
// well as colour: done a tick, now a filled dot inside a ring, todo a hollow
// dot, skipped a dash. The current step (`current`, an index, or else the
// first step whose state is 'now') has aria-current="step"; every step says
// its state in visually hidden words (", skipped"). An unknown state throws.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { fmtCount } from '../../lib/passport-format.js';
import { gapMark } from './roll.js';

export const RING_SIZES = Object.freeze([18, 40, 104]);
export const STEP_STATES = Object.freeze(['done', 'now', 'todo', 'skipped']);
export const TOTAL_NOT_STATED = 'total not stated';

const SVG_OPEN = '<svg class="kit-ring__svg{cls}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
const TICK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8.5l2.5 2.5L12 5.5"/></svg>';

const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const round = (n, places) => Number(n.toFixed(places));

/**
 * The parts every progress drawing shares: { value, total, known, p, f }.
 * `known` is true when the total is stated: a finite number, 0 included
 * (R116). `p` is the arc in 0..100, `f` the fill in 0..1, both clamped; a
 * total of 0 is empty at 0 done and full past it (the clamp of "3 of 0").
 */
export function progressParts({ value, total } = {}) {
  const v = num(value);
  const t = num(total);
  const known = t !== null && t >= 0;
  let frac = 0;
  if (known && v !== null) frac = t === 0 ? (v > 0 ? 1 : 0) : Math.min(Math.max(v / t, 0), 1);
  return { value: v, total: known ? t : null, known, p: round(frac * 100, 2), f: round(frac, 4) };
}

/** progressArc({ value, total } | null) -> the bare arc svg (aria-hidden). See the header. */
export function progressArc(ring) {
  const parts = progressParts(ring || {});
  let cls = '';
  if (!ring || !parts.known) cls = ' is-unknown';
  else if (parts.value === null || parts.p === 0) cls = ' is-empty';
  return SVG_OPEN.replace('{cls}', cls)
    + '<circle class="kit-ring__track" cx="8" cy="8" r="7" pathLength="100"/>'
    + `<circle class="kit-ring__arc" cx="8" cy="8" r="7" pathLength="100" style="--ring-p: ${parts.known ? parts.p : 25}"/>`
    + '</svg>';
}

// The aria attributes of a progressbar for these parts.
function valueAttrs(parts, label) {
  let out = ` role="progressbar" aria-label="${escapeHtml(label)}" aria-valuemin="0"`;
  if (parts.value === null) return out;
  if (parts.known) {
    out += ` aria-valuenow="${Math.min(Math.max(parts.value, 0), parts.total)}" aria-valuemax="${parts.total}"`;
    out += ` aria-valuetext="${escapeHtml(`${fmtCount(parts.value)} of ${fmtCount(parts.total)}`)}"`;
  } else {
    out += ` aria-valuetext="${escapeHtml(`${fmtCount(parts.value)} done, ${TOTAL_NOT_STATED}`)}"`;
  }
  return out;
}

const valueText = (parts) => (parts.value === null ? gapMark() : escapeHtml(fmtCount(parts.value)));
// Not stated: "done, total not stated" beside a ring and on the bar; inside
// the 104 ring only "total not stated" (under the big value: "done" does not
// fit there).
const ofText = (parts, sep, inside = false) => {
  if (parts.known) return `${sep}${escapeHtml(fmtCount(parts.total))}`;
  return inside ? ` ${TOTAL_NOT_STATED}` : ` done, ${TOTAL_NOT_STATED}`;
};

/** progressRing({ value, total, size, label }) -> string. See the header. */
export function progressRing({ value, total, size = 104, label = 'Progress' } = {}) {
  if (!RING_SIZES.includes(size)) throw new Error(`progressRing: size must be one of ${RING_SIZES.join(', ')} (got ${size})`);
  const parts = progressParts({ value, total });
  const inside = size === 104;
  const cls = `kit-ring kit-ring--${size}${inside ? ' kit-ring--in' : ''}${parts.known ? '' : ' kit-ring--unknown'}`;
  return `<div class="${cls}"${valueAttrs(parts, String(label || 'Progress'))}>`
    + progressArc(parts.known ? { value: parts.value, total: parts.total } : null)
    + `<span class="kit-ring__n" aria-hidden="true"><span class="kit-ring__v">${valueText(parts)}</span>`
    + `<span class="kit-ring__of">${ofText(parts, ' / ', inside)}</span></span>`
    + '</div>';
}

/** progressBar({ value, total, label, next }) -> string. See the header. */
export function progressBar({ value, total, label = 'Progress', next } = {}) {
  const parts = progressParts({ value, total });
  const name = String(label || 'Progress');
  const nextText = next === null || next === undefined ? '' : String(next).trim();
  return `<div class="kit-bar${parts.known ? '' : ' kit-bar--unknown'}"${valueAttrs(parts, name)}>`
    + `<div class="kit-bar__head" aria-hidden="true"><span class="kit-bar__label">${escapeHtml(name)}</span>`
    + `<span class="kit-bar__n">${valueText(parts)}<span class="kit-bar__of">${ofText(parts, ' / ')}</span></span></div>`
    + `<div class="kit-bar__track"><span class="kit-bar__fill" style="--bar-f: ${parts.known ? parts.f : 0}"></span></div>`
    + (nextText ? `<p class="kit-bar__next">${escapeHtml(nextText)}</p>` : '')
    + '</div>';
}

const STEP_WORDS = Object.freeze({ done: 'done', now: 'current step', todo: 'to do', skipped: 'skipped' });

function stepMark(state) {
  if (state === 'done') return TICK;
  if (state === 'skipped') return '<span class="kit-step__dash"></span>';
  return `<span class="kit-step__dot kit-step__dot--${state}"></span>`;
}

/** stepTracker({ steps, current }) -> string. See the header. */
export function stepTracker({ steps, current } = {}) {
  if (!Array.isArray(steps) || steps.length === 0) throw new Error('stepTracker: steps must be a non-empty array');
  for (const s of steps) {
    if (!s || !STEP_STATES.includes(s.state)) throw new Error(`stepTracker: state must be one of ${STEP_STATES.join(', ')} (got ${s && s.state})`);
  }
  const at = Number.isInteger(current) && current >= 0 && current < steps.length
    ? current : steps.findIndex((s) => s.state === 'now');
  const items = steps.map((s, i) => `<li class="kit-step kit-step--${s.state}"${i === at ? ' aria-current="step"' : ''}>`
    + `<span class="kit-step__mark" aria-hidden="true">${stepMark(s.state)}</span>`
    + `<span class="kit-step__label">${escapeHtml(s.label == null ? '' : String(s.label))}</span>`
    + `<span class="kit-vh">, ${STEP_WORDS[s.state]}</span></li>`).join('');
  return `<ol class="kit-steps" style="--steps-n: ${steps.length}">${items}</ol>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['ring-empty', 'ring-part', 'ring-full', 'ring-unknown-total', 'bar-empty', 'bar-part', 'bar-full', 'bar-unknown-total', 'steps-mixed']);

const spec = (state, label, html) => Object.freeze({ state, label, html });
const row = (...parts) => `<div class="kit-prog-spec">${parts.join('')}</div>`;
const LABEL = 'This week’s capture';

export const SPECIMENS = Object.freeze([
  spec('ring-empty', 'Nothing captured yet: an empty ring, never a gap',
    row(progressRing({ value: 0, total: 19, label: LABEL }))),
  spec('ring-part', 'Twelve of nineteen, at 104, 40 and 18',
    row(progressRing({ value: 12, total: 19, label: LABEL }), progressRing({ value: 12, total: 19, size: 40, label: LABEL }),
      progressRing({ value: 12, total: 19, size: 18, label: LABEL }))),
  spec('ring-full', 'All nineteen captured: the ring closes',
    row(progressRing({ value: 19, total: 19, label: LABEL }))),
  spec('ring-unknown-total', 'The total is not stated: a turning quarter, no percentage',
    row(progressRing({ value: 7, total: null, label: 'Import' }), progressRing({ value: 7, total: null, size: 40, label: 'Import' }))),
  spec('bar-empty', 'Nothing done yet: an empty track, never a gap',
    progressBar({ value: 0, total: 4, label: 'Backup', next: 'Next: copying posts' })),
  spec('bar-part', 'Three of four, with the next step under it',
    progressBar({ value: 3, total: 4, label: 'Backup', next: 'Next: copying covers' })),
  spec('bar-full', 'All four done',
    progressBar({ value: 4, total: 4, label: 'Backup', next: 'Backup saved on this Mac' })),
  spec('bar-unknown-total', 'The total is not stated: a hatched track, no percentage',
    progressBar({ value: 7, total: null, label: 'Import' })),
  spec('steps-mixed', 'Done, skipped, now and to do, each its own shape',
    stepTracker({
      steps: [{ label: 'Spotify', state: 'done' }, { label: 'TikTok', state: 'skipped' }, { label: 'Apple Music', state: 'now' }, { label: 'YouTube', state: 'todo' }],
      current: 2,
    })),
]);
