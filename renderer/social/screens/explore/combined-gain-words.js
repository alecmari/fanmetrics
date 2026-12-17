// screens/explore/combined-gain-words.js — ONE wording module for the phrases
// that describe a COMBINED streams figure (owner ruling 2026-10-12): what it
// covers, how many days it spans, why a service was left out, and which
// tracks it counts. Pure; shared by questions/catalog.js and
// families/growth.js so the two never drift apart.

import { fmtDay } from '../../lib/passport-format.js';

const nn = (v) => (v === null || v === undefined || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const plural = (n, one, many) => (n === 1 ? one : many);

/** "across 4 of 5 services" / "across 5 services" from (n, of); '' when n unknown. */
export function coverageWords(n, of) {
  if (!Number.isInteger(n)) return '';
  const total = Number.isInteger(of) ? of : n;
  const noun = plural(total, 'service', 'services');
  return n === total ? `across ${total} ${noun}` : `across ${n} of ${total} ${noun}`;
}

/** "over 8 days" / "over 7–9 days"; '' when the span is unknown. */
export function spanWords(min, max) {
  const lo = nn(min);
  if (lo === null) return '';
  const hi = nn(max) === null ? lo : nn(max);
  const d = (k) => `${k} ${k === 1 ? 'day' : 'days'}`;
  return lo === hi ? `over ${d(lo)}` : `over ${lo}–${d(hi)}`;
}

/** "8 days" / "7–9 days" (no "over"), for a per-service parenthesis. */
export function spanBare(min, max) {
  return spanWords(min, max).replace(/^over /, '');
}

const EXCLUDED = Object.freeze({
  'first-reading': 'no earlier reading',
  'too-recent': 'its earlier reading is under 4 days old',
  'basis-changed': 'counter restated, so no like-for-like gain',
  'unconfirmed-drop': 'latest reading is an unconfirmed drop',
  'prior-too-old': 'its earlier reading is over 21 days old',
  'rounded-counts': 'the service rounds its counts, so no weekly change',
  'not-read-recently': 'not read in the latest window',
  'window-mismatch': 'read over a shorter window, so not added to a 90-day figure',
});

/** Why a service is left out of a combined gain, in words. */
export function excludedWords(reason, through) {
  const w = EXCLUDED[reason] || EXCLUDED['first-reading'];
  return w + (reason === 'not-read-recently' && through ? ` (last read ${fmtDay(String(through).slice(0, 10))})` : '');
}

/**
 * "2 of 3 tracks" when the combined figure does not cover every track on every
 * included service (rule 5), else ''. `tracks` is the read model's
 * {measured, total, perService:{min,max}, complete}.
 */
export function trackWords(tracks) {
  const t = tracks && typeof tracks === 'object' ? tracks : null;
  if (!t || !Number.isInteger(t.total) || t.total <= 0) return '';
  const noun = plural(t.total, 'track', 'tracks');
  if (Number.isInteger(t.measured) && t.measured < t.total) return `${t.measured} of ${t.total} ${noun}`;
  const ps = t.perService && typeof t.perService === 'object' ? t.perService : null;
  if (ps && Number.isInteger(ps.min) && ps.min < t.total) {
    return ps.max === ps.min ? `${ps.min} of ${t.total} ${noun} on each service`
      : `${ps.min}–${ps.max} of ${t.total} ${noun} per service`;
  }
  if (t.complete === false) return `not every one of ${t.total} ${noun}`;
  return '';
}
