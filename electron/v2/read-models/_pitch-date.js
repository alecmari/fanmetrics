'use strict';

// _pitch-date.js — read-side normaliser for pitch_submissions date text
// (2026-09-24 optimize-16, #32).
//
// pitch_submissions.date_pitched / date_resolved are stored as whatever the
// capture surface printed. Most rows are ISO ("2026-07-10" or a full ISO
// instant), but SubmitHub rows carry the site's own display text: absolute
// dates ("Oct 03, 2025") and relative ones ("4 months ago", "a year ago").
//
// parsePitchDate(value) → 'YYYY-MM-DD' | null
//   - ISO date / instant           → its calendar date (first 10 chars)
//   - "Oct 03, 2025" / "3 Oct 2025" → the same calendar date, as ISO
//   - relative text, '' or garbage  → null ("undated")
//
// A relative phrase is anchored to the moment it was captured, which is not
// stored with the row, so it cannot be turned into a date honestly — it is
// reported as undated and counted by the caller, never guessed.

const MONTHS = Object.freeze({
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
});

const FULL_MONTHS = Object.freeze(['january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december']);

function _iso(y, m, d) {
  if (!(y >= 1900 && y <= 2999) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  // Reject impossible days ("Feb 30") rather than letting Date roll them over.
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function _month(word) {
  const w = String(word || '').toLowerCase().replace(/\.$/, '');
  if (MONTHS[w]) return MONTHS[w];
  // Full month names ("October") — only when the word really is that month.
  const i = FULL_MONTHS.indexOf(w);
  return i >= 0 ? i + 1 : null;
}

function parsePitchDate(value) {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;

  let m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(s);
  if (m) return _iso(Number(m[1]), Number(m[2]), Number(m[3]));

  // "Oct 03, 2025" · "October 3 2025" · "Sept. 3, 2025"
  m = /^([A-Za-z]{3,9}\.?)\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m) {
    const mo = _month(m[1]);
    return mo ? _iso(Number(m[3]), mo, Number(m[2])) : null;
  }
  // "3 Oct 2025" · "03 October, 2025"
  m = /^(\d{1,2})\s+([A-Za-z]{3,9}\.?),?\s+(\d{4})$/.exec(s);
  if (m) {
    const mo = _month(m[2]);
    return mo ? _iso(Number(m[3]), mo, Number(m[1])) : null;
  }
  return null;
}

module.exports = { parsePitchDate };
