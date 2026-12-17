// components/kit/age.js — K14, the age meter and the data-through chip (1.9
// Plan B, Task 14; mockups/1.9/design-direction.src.html `.fr` and
// `.fresh-pill`).
//
//   ageState(days, { freshDays, staleDays, connected }) -> AGE_STATES member
//   ageMeter({ state, label, basis, spoken }) -> string
//   dataThroughChip({ date, ageDays, state, action, now, noneWords, splitLead }) -> string
//
// THE METER is three short segments. The number lit tells the state without
// colour: current lights three (in the good colour), due two and late one (in
// the warn colour), never none; unreadable (the source is not connected) is
// hatched (`kit-age--hatched`). Colour only supports the count; red is never
// used (late data is not broken). The meter is never a source glyph: those
// six marks stay the source's (no source-glyph, pp-glyph or prov-glyph class).
// The whole meter is one image (role="img") named by its label; the label
// from AGE_LABELS (or the caller's `label`) sits beside the segments, and
// `basis` ('calendar' | 'since-last-capture') adds Plan A's words after it
// (BASIS_WORDS from the source card). `spoken` replaces the name when the
// label is a short form ("73 d" read as "73 days old"). A state that is not
// one of AGE_STATES (missing included) draws nothing: '' (an unknown age is
// not "never", R108).
//
// ageState is the brief's rule with inclusive thresholds: `connected ===
// false` is 'unreadable'; no reading (null, undefined, or a count that is not
// a number) is 'never'; `days <= freshDays` is 'current'; `days <= staleDays`
// is 'due'; otherwise 'late'. The defaults are the mockup's legend: current
// up to 7 days, due up to 14.
//
// THE CHIP says how far the data reaches: "Data through Nov 9 · 3 days old",
// the date through fmtDay. 0 days reads "today", 1 "1 day old". With the age
// unknown it reads "Data through Nov 9"; with no date, "No data yet" beside
// the never meter. The state is the caller's `state`, or worked out from
// `ageDays`; with a date and neither, nothing claims a state (no meter, no
// state word: an unknown age is not "never", ruling R108). The age part sits in its own span (`kit-through__age`) so
// a narrow bar can drop it. Its meter is drawn without a label and hidden;
// the state's word is in visually hidden text instead. With `action` the
// chip is a button (`data-action`, the kit focus ring): pressing it is how a
// screen shows what is stale (Plan D wires it); without, a span.
//
// Two small options (1.9 Task 20, rulings R123 and R125), both off by
// default: `noneWords` replaces "No data yet" as the visible words with no
// date (the top bar's pill says "Never captured"), and `splitLead` puts the
// "Data through " lead in its own span (`kit-through__lead`), so a narrow bar
// can drop it and keep the date: the chip's short form.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { fmtCount, fmtDay, parseWhen } from '../../lib/passport-format.js';
import { BASIS_WORDS } from './source-card.js';

export const AGE_STATES = Object.freeze(['current', 'due', 'late', 'never', 'unreadable']);

export const AGE_LABELS = Object.freeze({
  current: 'Current', due: 'Due', late: 'Late', never: 'Never captured', unreadable: 'Not connected',
});

const LIT = Object.freeze({ current: 3, due: 2, late: 1, never: 0, unreadable: 0 });

/** The default thresholds (days), from the mockup's legend. */
export const AGE_FRESH_DAYS = 7;
export const AGE_STALE_DAYS = 14;

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** ageState(days, { freshDays, staleDays, connected }) -> the state. See the header. */
export function ageState(days, { freshDays = AGE_FRESH_DAYS, staleDays = AGE_STALE_DAYS, connected } = {}) {
  if (connected === false) return 'unreadable';
  // A threshold that is not a finite number falls back to its default.
  const fresh = Number.isFinite(Number(freshDays)) && freshDays !== null && freshDays !== '' ? Number(freshDays) : AGE_FRESH_DAYS;
  const stale = Number.isFinite(Number(staleDays)) && staleDays !== null && staleDays !== '' ? Number(staleDays) : AGE_STALE_DAYS;
  if (days === null || days === undefined || days === '') return 'never';
  const d = Number(days);
  if (!Number.isFinite(d)) return 'never';
  if (d <= fresh) return 'current';
  if (d <= stale) return 'due';
  return 'late';
}

function segments(state) {
  const lit = LIT[state];
  let out = '';
  for (let i = 0; i < 3; i += 1) out += `<span class="kit-age__seg${i < lit ? ' is-lit' : ''}"></span>`;
  return out;
}

const rootClass = (state) => `kit-age kit-age--${state}${state === 'unreadable' ? ' kit-age--hatched' : ''}`;

/** ageMeter({ state, label, basis, spoken }) -> the meter with its label. See the header. */
export function ageMeter({ state, label, basis, spoken } = {}) {
  // A state that is not one of AGE_STATES draws no meter: an unknown age is
  // never "Never captured" (rulings R84, R108; final review A1 M2).
  if (!AGE_STATES.includes(state)) return '';
  const s = state;
  const shownLabel = text(label) || AGE_LABELS[s];
  const basisWords = BASIS_WORDS[basis] || '';
  const name = text(spoken) || (basisWords ? `${shownLabel}, ${basisWords}` : shownLabel);
  return `<span class="${rootClass(s)}" role="img" aria-label="${escapeHtml(name)}" data-age="${s}">`
    + `<span class="kit-age__meter">${segments(s)}</span>`
    + `<span class="kit-age__label">${escapeHtml(shownLabel)}</span>`
    + (basisWords ? `<span class="kit-age__basis">${escapeHtml(basisWords)}</span>` : '')
    + '</span>';
}

function ageWords(n) {
  if (n === 0) return 'today';
  if (n === 1) return '1 day old';
  return `${fmtCount(n)} days old`;
}

/** dataThroughChip({ date, ageDays, state, action, now, noneWords, splitLead }) -> the chip. See the header. */
export function dataThroughChip({ date, ageDays, state, action, now, noneWords, splitLead = false } = {}) {
  const opts = now === undefined ? { absent: null } : { absent: null, now };
  let day = null;
  try {
    if (parseWhen(date)) day = fmtDay(date, opts);
  } catch (_) { day = null; }
  const n = ageDays === null || ageDays === undefined || ageDays === '' ? null : Number(ageDays);
  const days = Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  // The state: given by the caller, or worked out from a given age. With a
  // date but neither, the age is unknown (ruling R108): no meter and no state
  // word, never "Never captured". The kit reads no clock.
  let s = null;
  if (!day) s = 'never';
  else if (AGE_STATES.includes(state)) s = state;
  else if (days !== null) s = ageState(days);
  const act = text(action);
  const tag = act ? 'button' : 'span';
  const cls = `kit-through${s ? ` kit-through--${s}` : ''}${act ? ' kit-through--btn' : ''}`;
  const attrs = act ? `type="button" class="${cls}" data-action="${escapeHtml(act)}"` : `class="${cls}"`;
  const none = text(noneWords) || 'No data yet';
  const lead = splitLead ? '<span class="kit-through__lead">Data through </span>' : 'Data through ';
  const words = day
    ? `${lead}${escapeHtml(day)}` + (days === null ? '' : `<span class="kit-through__age"> · ${escapeHtml(ageWords(days))}</span>`)
    : escapeHtml(none);
  return `<${tag} ${attrs}>`
    + (s ? `<span class="${rootClass(s)}"><span class="kit-age__meter" aria-hidden="true">${segments(s)}</span></span>` : '')
    + `<span class="kit-through__text">${words}</span>`
    + (s ? `<span class="kit-vh">, ${escapeHtml(AGE_LABELS[s])}</span>` : '')
    + `</${tag}>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['current', 'due', 'late', 'never', 'unreadable', 'chip-hover', 'chip-pressed', 'chip-focus']);

const NOW = '2026-11-12T18:00:00Z';
const spec = (state, label, html) => Object.freeze({ state, label, html });
const pair = (meter, chip) => `<div class="kit-age-spec">${meter}${chip}</div>`;
const chipAt = (date, ageDays, state, extra = {}) => dataThroughChip({ date, ageDays, state, now: NOW, ...extra });
const force = (html, cls) => html.replace('class="kit-through ', `class="kit-through ${cls} `);

export const SPECIMENS = Object.freeze([
  spec('current', 'Captured within the week: three lit',
    pair(ageMeter({ state: 'current', basis: 'calendar' }), chipAt('2026-11-12', 0, 'current'))),
  spec('due', 'Due for a capture: two lit',
    pair(ageMeter({ state: 'due', basis: 'since-last-capture' }), chipAt('2026-11-03', 9, 'due'))),
  spec('late', 'Late: one lit, and the number dims',
    pair(ageMeter({ state: 'late' }), chipAt('2026-10-21', 22, 'late'))),
  spec('never', 'Never captured: none lit, never a zero',
    pair(ageMeter({ state: 'never' }), chipAt(null, null, 'never'))),
  spec('unreadable', 'Not connected: the meter is hatched',
    pair(ageMeter({ state: 'unreadable' }), chipAt('2026-10-02', 41, 'unreadable'))),
  spec('chip-hover', 'The chip as a button, under the pointer',
    force(chipAt('2026-11-03', 9, undefined, { action: 'kit-noop' }), 'is-hover')),
  spec('chip-pressed', 'The chip as a button, pressed',
    force(chipAt('2026-11-03', 9, undefined, { action: 'kit-noop' }), 'is-pressed')),
  spec('chip-focus', 'The chip as a button, keyboard focus',
    force(chipAt('2026-11-03', 9, undefined, { action: 'kit-noop' }), 'is-focus')),
]);
