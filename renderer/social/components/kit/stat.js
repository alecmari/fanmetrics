// components/kit/stat.js — K13, the stat (1.9 Plan B, Task 14;
// mockups/1.9/design-direction.src.html `.stat` and `.delta`).
//
//   stat({ label, value, format, delta, age, source, size, inverse, spark }) -> string
//
// A stat is a label, the number, then a foot with the change chip and the age
// meter, on the sunken plane (or the inverse plane). Every argument is plain
// data and is escaped, except `spark`.
//
//   value    the reading; drawn with rollMarkup (components/kit/roll.js), so
//            a screen can roll it later with rollTo. Missing is the gap mark,
//            never 0. Hanken, tabular, never the serif.
//   format   a function from lib/passport-format.js (fmtCount, fmtCompact,
//            fmtPct, …); fmtCount when not given.
//   delta    { value, rounded, unit } | null: the change since the reading
//            before, in the value's own count units (the stat works out the
//            earlier reading as value - delta.value). null (or a value that
//            is not a number) draws no chip. The words come from
//            describeChange (the passport's own wording: "+412 (+0.8%)",
//            "No change", "No measurable change", "≈ +100 (+11%)"); with no
//            reading to compare against they are the signed change alone
//            (fmtSigned, with ≈ when rounded). A rise is the good tint with ▲;
//            a fall (▼) and no change are neutral ink on the sunken plane,
//            never red. A stat whose value is itself a percent or another
//            unit passes `delta.unit` ("pts"): the chip then shows the signed
//            change with that unit and no percent of a percent ("+3 pts").
//   age      the model ageMeter takes ({ state, label, basis }): the meter is
//            drawn in the foot and the root carries data-age="<state>";
//            data-age="late" dims the number one step (law T-6). No other
//            state dims.
//   source   what the K6 sourceTrigger takes ({ id, expanded }): the number is
//            wrapped in the trigger, which opens its source card. With no
//            source (or no card id) the number is plain.
//   size     'md' (default) or 'lg' (the hero figure).
//   inverse  true draws the stat on the inverse plane.
//   spark    TRUSTED MARKUP (ruling R74): a sparkline a later task's chart kit
//            has already rendered, placed as given in `.kit-stat__spark`. It is
//            the one field that is not escaped, like sheet()'s `body`; never
//            pass user text through it. Not a string: no slot.
//
// It never throws: a data piece on a live screen draws what it can.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { APPROX, THIN, NO_CHANGE, describeChange, fmtCount, fmtRounded, fmtSigned, toNumber } from '../../lib/passport-format.js';
import { rollMarkup, rollText, GAP_LABEL } from './roll.js';
import { sourceTrigger } from './source-card.js';
import { ageMeter, AGE_STATES } from './age.js';

export const STAT_SIZES = Object.freeze(['md', 'lg']);

const GLYPH = Object.freeze({ up: '▲', down: '▼' });

// The chip's direction and words, or null for no chip.
function change(value, delta, format) {
  if (!delta || typeof delta !== 'object') return null;
  const n = toNumber(delta.value);
  if (n === null) return null;
  const rounded = delta.rounded === true;
  const unit = delta.unit === null || delta.unit === undefined ? '' : String(delta.unit).trim();
  const to = rollText(value, { format }) === null ? null : toNumber(value);
  let kind;
  let words;
  if (to !== null) {
    const d = describeChange({ from: to - n, to, rounded });
    kind = d.kind === 'up' || d.kind === 'down' ? d.kind : 'flat';
    words = kind === 'flat' ? d.text : (unit ? `${d.valueText} ${unit}` : d.text);
  } else {
    kind = n > 0 ? 'up' : (n < 0 ? 'down' : 'flat');
    words = kind === 'flat' ? NO_CHANGE : `${rounded ? APPROX + THIN : ''}${fmtSigned(n)}${unit ? ` ${unit}` : ''}`;
  }
  if (!words) return null;
  return { kind, words };
}

function chip(c) {
  const glyph = GLYPH[c.kind] ? `<span class="kit-stat__glyph" aria-hidden="true">${GLYPH[c.kind]}</span>` : '';
  return `<span class="kit-stat__delta kit-stat__delta--${c.kind}">${glyph}<span>${escapeHtml(c.words)}</span></span>`;
}

// The number, wrapped in the source trigger when there is a card for it.
function number(value, format, source) {
  const roll = rollMarkup(value, { format });
  const id = source && typeof source === 'object' ? source.id : null;
  if (id === null || id === undefined || String(id).trim() === '') return roll;
  const label = rollText(value, { format }) ?? GAP_LABEL;
  let trigger;
  try {
    trigger = sourceTrigger({ id, label, expanded: source.expanded === true });
  } catch (_) {
    return roll;
  }
  // The trigger draws its label as text; the number inside it is the roll,
  // spliced in place of that text up to the first </span>. This depends on
  // sourceTrigger's inner shape, pinned by "the source-trigger splice" in
  // tests/r19-kit-stat.test.js: change one, that test fails.
  const open = '<span class="kit-source-trigger__num">';
  const at = trigger.indexOf(open);
  const end = at < 0 ? -1 : trigger.indexOf('</span>', at + open.length);
  if (end < 0) return roll;
  return trigger.slice(0, at + open.length) + roll + trigger.slice(end);
}

/** stat({ label, value, format, delta, age, source, size, inverse, spark }) -> the stat. See the header. */
export function stat({ label, value, format, delta, age, source, size = 'md', inverse = false, spark } = {}) {
  const f = typeof format === 'function' ? format : fmtCount;
  const sz = STAT_SIZES.includes(size) ? size : 'md';
  const ageState = age && typeof age === 'object' && AGE_STATES.includes(age.state) ? age.state : null;
  const c = change(value, delta, f);
  const foot = (c ? chip(c) : '') + (ageState ? ageMeter(age) : '');
  const name = label === null || label === undefined ? '' : String(label);
  return `<div class="kit-stat kit-stat--${sz}${inverse ? ' kit-stat--inv' : ''}"${ageState ? ` data-age="${ageState}"` : ''}>`
    + `<span class="kit-stat__label">${escapeHtml(name)}</span>`
    + `<span class="kit-stat__value">${number(value, f, source)}</span>`
    + (foot ? `<span class="kit-stat__foot">${foot}</span>` : '')
    + (typeof spark === 'string' && spark ? `<span class="kit-stat__spark">${spark}</span>` : '')
    + '</div>';
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['rest', 'rising', 'falling', 'missing', 'rounded', 'inverse', 'large', 'with-age', 'with-source']);

const spec = (state, label, html) => Object.freeze({ state, label, html });

export const SPECIMENS = Object.freeze([
  spec('rest', 'A reading with no change to show', stat({ label: 'Followers', value: 12410 })),
  spec('rising', 'A rise: the good tint and an up mark', stat({ label: 'Listeners', value: 48200, delta: { value: 1500 } })),
  spec('falling', 'A fall stays neutral ink, with a down mark', stat({ label: 'Saves', value: 2960, delta: { value: -140 } })),
  spec('missing', 'No reading: a gap, never zero', stat({ label: 'Streams', value: null, delta: null })),
  spec('rounded', 'The service rounds it: the approximately sign', stat({ label: 'Views', value: 13000, format: fmtRounded, delta: { value: 1000, rounded: true } })),
  spec('inverse', 'On the inverse plane', stat({ label: 'Gained this week', value: 1930, delta: { value: 58 }, inverse: true })),
  spec('large', 'The hero size', stat({ label: 'Followers gained, 7 days', value: 1204, delta: { value: 129 }, size: 'lg' })),
  spec('with-age', 'Late data: the meter shows it and the number dims',
    stat({ label: 'Monthly listeners', value: 46700, delta: { value: 0 }, age: { state: 'late', basis: 'calendar' } })),
  spec('with-source', 'A number you can press for its source',
    stat({ label: 'Monthly listeners', value: 48200, delta: { value: 1500 }, age: { state: 'current' }, source: { id: 'kitsp-stat-src' } })),
]);
