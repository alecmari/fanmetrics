// adapters/_shared/finding-headline.js — release-18 insights (2026-10-26).
//
// FINDING-FIRST CHART HEADLINES. A chart card's headline states what the chart
// shows, with the real numbers and the comparison period named:
//
//     "Followers are up 12% over the last 12 months: 48,213"
//     "Spotify streams are down 4.2% on the usual week: 3,180 in the week to Oct 19"
//
// and the bare title ("Trends", "Followers over time") moves to the small
// kicker above it. The rules (owner research guide, "Data" and "Writing"):
//
//   · actual numbers, never adjectives — no "surged", "rapidly", "almost";
//   · whole-number percentages, one decimal under 10% ("4.2%", "12%");
//   · the comparison period is always named;
//   · not enough data → the plain title, no headline (never a guessed one);
//   · a percentage from a tiny base says nothing ("up 286,313%"): when the
//     figure grew 10× or more, or at least doubled from a base under 1,000,
//     the headline states the plain change instead — "Views grew from 172 to
//     492,630 between hour 14 and day 7" — or, for a comparison that is not a
//     span ("the usual week"), the multiple: "… are 12× the usual week".
//
// Pure: no DOM, no clock, no fetch. Returns TEXT; the caller escapes it.

import { MINUS, fmtCount, fmtPct } from '../../lib/passport-format.js';

// Words a headline may never carry (tests/r18-insights-headlines.test.js scans
// every generated headline against this list).
export const BANNED_HEADLINE_WORDS = Object.freeze([
  'surged', 'surge', 'soared', 'soaring', 'skyrocketed', 'plummeted', 'plunged',
  'crashed', 'exploded', 'rapidly', 'dramatically', 'massive', 'huge', 'almost',
]);

/**
 * pctText(pct) → "12%" · "4.2%" · "0.4%" (unsigned magnitude), or null.
 * Whole numbers at 10% and above; one decimal under 10%. A value that rounds
 * to 0.0 returns "0%".
 */
export function pctText(pct) {
  const n = Number(pct);
  if (pct == null || !Number.isFinite(n)) return null;
  const a = Math.abs(n);
  if (a >= 9.95) return `${fmtCount(Math.round(a))}%`;
  const one = Math.round(a * 10) / 10;
  if (one === 0) return '0%';
  return fmtPct(one);
}

/**
 * changePct(current, previous) → percent change, or null when there is no
 * honest base (previous missing, zero or negative; current missing).
 */
export function changePct(current, previous) {
  const c = Number(current);
  const p = Number(previous);
  if (current == null || previous == null || !Number.isFinite(c) || !Number.isFinite(p) || p <= 0) return null;
  return ((c - p) / p) * 100;
}

// A rise this large, or from a base this small, is stated as numbers, not a
// percentage (see the header): 10× or more, or at least double from < 1,000.
export const SMALL_BASE = 1000;
export const BIG_MULTIPLE = 10;

/**
 * isTinyBase(current, previous) → true when a percentage would mislead: the
 * figure rose to BIG_MULTIPLE× or more, or at least doubled from a base under
 * SMALL_BASE. Falls are always a bounded percentage (never below −100%).
 */
export function isTinyBase(current, previous) {
  const c = Number(current);
  const p = Number(previous);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p <= 0 || c <= p) return false;
  const ratio = c / p;
  return ratio >= BIG_MULTIPLE || (p < SMALL_BASE && ratio >= 2);
}

/** multipleText(ratio) → "2,864×" (whole at 10× and up) · "3.4×", or null. */
export function multipleText(ratio) {
  const r = Number(ratio);
  if (!Number.isFinite(r) || r <= 0) return null;
  if (r >= 9.95) return `${fmtCount(Math.round(r))}×`;
  return `${String(Math.round(r * 10) / 10)}×`;
}

/**
 * findingHeadline({ title, subject, plural, current, previous, period, value,
 *                   between, base, note, fromText, toText })
 *   title     the bare chart title — becomes the kicker, and the fallback
 *   subject   what moved, sentence case ("Followers", "Spotify streams")
 *   plural    true when the subject takes "are" (default: true)
 *   current   the figure now (number)
 *   previous  the figure at the start of / during the comparison period
 *   period    the comparison period, worded to follow the verb
 *             ("over the last 30 days", "on the usual week")
 *   value     the figure to print after the colon, already formatted
 *             ("48,213", "3,180 in the week to Oct 19")
 *   — used only when the base is too small for a percentage (isTinyBase):
 *   between   the span worded for "grew from A to B …" ("between hour 14 and
 *             day 7"); defaults to `period`
 *   base      a comparison that is NOT a span ("the usual week"): the
 *             headline then states the multiple ("… are 12× the usual week")
 *   note      words after the from→to sentence (" on @handle")
 *   fromText / toText  the two figures, already formatted (default fmtCount)
 * → { headline, kicker, direction, pct }
 *   headline  the finding sentence, or `title` when there is not enough data
 *   kicker    `title` when a headline was made, else null (the title IS the head)
 *   direction 'up' | 'down' | 'flat' | null
 */
export function findingHeadline({
  title = '', subject = '', plural = true, current = null, previous = null, period = '', value = '',
  between = '', base = '', note = '', fromText = '', toText = '',
} = {}) {
  const fallback = { headline: String(title || ''), kicker: null, direction: null, pct: null };
  const pct = changePct(current, previous);
  if (pct == null || !subject || !period) return fallback;
  const verb = plural ? 'are' : 'is';
  const tail = value ? `: ${value}` : '';
  if (isTinyBase(current, previous)) {
    const out = { kicker: title || null, direction: 'up', pct: Math.round(pct * 10) / 10 };
    if (base) {
      return { ...out, headline: `${subject} ${verb} ${multipleText(Number(current) / Number(previous))} ${base}${tail}` };
    }
    const from = fromText || fmtCount(Math.round(Number(previous)));
    const to = toText || fmtCount(Math.round(Number(current)));
    return { ...out, headline: `${subject} grew from ${from} to ${to} ${between || period}${note || ''}` };
  }
  const txt = pctText(pct);
  if (txt === '0%') {
    return { headline: `${subject} ${verb} unchanged ${period}${tail}`, kicker: title || null, direction: 'flat', pct: 0 };
  }
  const direction = pct > 0 ? 'up' : 'down';
  return {
    headline: `${subject} ${verb} ${direction} ${txt} ${period}${tail}`,
    kicker: title || null,
    direction,
    pct: Math.round(pct * 10) / 10,
  };
}

/** signedPctText(pct) → "+12%" · "−4.2%" (U+2212) · "0%", or null. */
export function signedPctText(pct) {
  const t = pctText(pct);
  if (t == null) return null;
  if (t === '0%') return t;
  return (Number(pct) > 0 ? '+' : MINUS) + t;
}
