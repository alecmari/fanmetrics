// overlays/what-else/model.js — 1.9 Plan D, Group 0, Task 7a (X1).
//
// THE "WHAT ELSE HAPPENED" VIEW MODEL. Pure: the X1 answer from
// `api.v2.crossData.whatElse.load` (electron/v2/read-models/what-else-read-model.js)
// in, a view model out. No DOM, no clock.
//
//   clampWindow(from, to) → { from, to, clamped }   (at most WE_MAX_DAYS)
//   whatElseVM(answer, { from, to, clamped }) →
//     { state: 'unavailable', line }
//     { state: 'empty', line, heldHere, note }
//     { state: 'ready', title, range, note, groups: [{ kind, label, rate,
//         items: [{ cardId, day, dayText, text, quote }] }], heldHere, cards }
//
// Rules: groups keep the model's order, except a measurement group (how this
// was captured) always goes last. A base rate is the model's own sentence
// (`baseRateText`); its reason code never reaches the view. The line `text`
// is the model's, timing only; the owner's own words (a post's caption, a
// note's body) ride apart as `quote` and are never joined into the line.
import { sourceCardFrom, sourceCardId, collectSourceCards } from '../../adapters/_shared/source-card.js';
import { fmtDay } from '../../lib/passport-format.js';

export const WE_MAX_DAYS = 120;
const DAY_MS = 86400000;
const QUOTE_MAX = 280;

export const UNAVAILABLE_TEXT = Object.freeze({
  'no-db': 'This Mac’s data is not open right now.',
  'bad-range': 'These dates could not be read.',
  span: 'Pick a window of 120 days or less.',
  'unknown-account': 'This artist is no longer in the app.',
});
export const ERROR_TEXT = 'This could not be read.';

const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const _ms = (d) => (typeof d === 'string' && RE_DAY.test(d) ? Date.parse(d + 'T00:00:00Z') : NaN);
const _iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Keep the last WE_MAX_DAYS days of a window that is longer than that. */
export function clampWindow(from, to) {
  const a = _ms(from);
  const b = _ms(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b - a <= WE_MAX_DAYS * DAY_MS) {
    return { from, to, clamped: false };
  }
  return { from: _iso(b - WE_MAX_DAYS * DAY_MS), to, clamped: true };
}

function _range(from, to) {
  return `${fmtDay(from)} to ${fmtDay(to)}`;
}

function _quote(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  // Clipped to exactly QUOTE_MAX characters, the last one the ellipsis.
  return t.length <= QUOTE_MAX ? t : t.slice(0, QUOTE_MAX - 1) + '…';
}

function _heldHere(answer) {
  const t = answer && answer.heldHere && typeof answer.heldHere.text === 'string' ? answer.heldHere.text.trim() : '';
  return t || null;
}

export function whatElseVM(answer, { from = null, to = null, clamped = false } = {}) {
  if (!answer || typeof answer !== 'object' || answer.error != null || answer.available !== true) {
    const reason = answer && typeof answer === 'object' && answer.available === false ? answer.reason : null;
    const line = reason && Object.prototype.hasOwnProperty.call(UNAVAILABLE_TEXT, reason) ? UNAVAILABLE_TEXT[reason] : ERROR_TEXT;
    return { state: 'unavailable', line };
  }
  const win = answer.window && typeof answer.window === 'object' ? answer.window : {};
  const f = from || win.from || null;
  const t = to || win.to || null;
  const note = clamped ? `Showing ${_range(f, t)}, the last ${WE_MAX_DAYS} days of this window.` : null;
  // A read whose groups are not a list is unreadable, never "nothing
  // happened" (S6 m4).
  if (!Array.isArray(answer.groups)) return { state: 'unavailable', line: ERROR_TEXT };
  const heldHere = _heldHere(answer);
  const raw = answer.groups
    .filter((g) => g && typeof g === 'object' && Array.isArray(g.items) && g.items.length);
  if (!raw.length) {
    return { state: 'empty', line: `Nothing else is on record for ${_range(f, t)}.`, heldHere, note };
  }
  // Stable: the answer's order, measurement groups moved to the end.
  const ordered = [...raw.filter((g) => !g.measurement), ...raw.filter((g) => g.measurement)];
  const entries = [];
  const groups = ordered.map((g) => {
    const kind = String(g.kind || '');
    const items = g.items.map((it, index) => {
      const item = it && typeof it === 'object' ? it : {};
      const text = typeof item.text === 'string' ? item.text : '';
      const id = sourceCardId('we', kind, index);
      const card = sourceCardFrom(item.sourceFacts, { id, sentence: text });
      if (card) entries.push({ id, facts: item.sourceFacts, sentence: text });
      const owner = kind === 'posts' ? item.caption : (kind === 'notes' ? item.body : null);
      return {
        cardId: card ? id : null,
        day: item.day || null,
        dayText: item.day ? fmtDay(item.day) : '',
        text,
        quote: _quote(owner),
      };
    });
    return {
      kind,
      label: typeof g.label === 'string' ? g.label : '',
      rate: typeof g.baseRateText === 'string' && g.baseRateText.trim() ? g.baseRateText : null,
      items,
    };
  });
  return {
    state: 'ready',
    title: 'What else happened',
    range: _range(f, t),
    note,
    groups,
    heldHere,
    cards: collectSourceCards(entries),
  };
}
