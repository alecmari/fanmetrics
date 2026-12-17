// screens/explore/report/pinned.js — 1.6 B7 (2026-09-30): pinned Ask answers
// print in the report, under "Pinned to this week's report".
//
// A pinned answer (screens/explore/ask-pins.js, "Pin to report" on the Ask
// sheet) keeps what the answer SAID when it was pinned: the sentence, its
// as-of and the question. It lives on this Mac only, so the engine's composed
// document never sees it; this module adds it to the document on the
// renderer side, as ONE ordinary section placed before the mandatory
// colophon, so the paginator, the on-screen preview and the PDF export
// (document.js renderReportDocument / buildExportHtml) all print the same
// thing. The stored sentence is printed verbatim, dated, and named as
// pinned — never re-worded, never presented as a fresh reading.
//
// Which pins: those pinned on or after the report window's first day (a
// pin made during the week belongs to that week's report). A document with no
// window takes every pin. Pure: no DOM, no storage, no clock.

import { fmtDay } from '../../../lib/passport-format.js';

export const PINNED_SECTION_ID = 'ask.pinned';
/** Most pins one report prints (the rest are counted in the caption). */
export const PINNED_CAP = 8;

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}

/** pinnedTitle(doc) → "Pinned to this week's report" (7-day window) or "Pinned to this report". */
export function pinnedTitle(doc) {
  const days = doc && doc.cover ? Number(doc.cover.windowDays) : NaN;
  return days === 7 ? 'Pinned to this week’s report' : 'Pinned to this report';
}

/** pinnedAnswersFor(pins, doc) → the pins that belong to this document, newest first. */
export function pinnedAnswersFor(pins, doc) {
  const list = Array.isArray(pins) ? pins.filter((p) => p && typeof p.q === 'string' && p.q && typeof p.sentence === 'string' && p.sentence) : [];
  const start = doc && doc.cover ? _day(doc.cover.windowStart) : null;
  return list
    .filter((p) => !start || (_day(p.pinnedAt) && _day(p.pinnedAt) >= start))
    .sort((a, b) => String(b.pinnedAt || '').localeCompare(String(a.pinnedAt || '')));
}

function _provenance(p) {
  const pinned = _day(p.pinnedAt);
  const asOf = _day(p.asOf);
  return [
    pinned ? `Pinned ${fmtDay(pinned)}` : 'Pinned',
    asOf ? `figures as of ${fmtDay(asOf)}` : null,
    'stored when pinned, on this Mac',
  ].filter(Boolean).join(' · ');
}

/**
 * pinnedSection(pins, doc) → the report section (document.js renderSection
 * shape), or null when nothing is pinned for this document.
 */
export function pinnedSection(pins, doc) {
  const list = pinnedAnswersFor(pins, doc);
  if (!list.length) return null;
  const shown = list.slice(0, PINNED_CAP);
  const more = list.length - shown.length;
  const title = pinnedTitle(doc);
  return {
    sectionId: PINNED_SECTION_ID,
    group: 'Ask',
    label: title,
    status: 'ok',
    unit: 'full',
    // Not a picked section: no remove control and no insert seam (document.js).
    mandatory: true,
    headline: { sentence: title },
    blocks: shown.map((p, i) => ({
      kind: 'answer',
      title: p.q,
      data: { question: p.q, answer: { sentence: p.sentence, figure: null } },
      caption: i === shown.length - 1 && more > 0 ? `And ${more} more pinned answer${more === 1 ? '' : 's'} not printed.` : null,
      provenance: _provenance(p),
    })),
    honesty: { limits: [] },
  };
}

/**
 * withPinnedAnswers(doc, pins) → a NEW document with the pinned section
 * placed before the colophon, or the same doc when nothing is pinned.
 */
export function withPinnedAnswers(doc, pins) {
  if (!doc || doc.ok !== true || !Array.isArray(doc.sections)) return doc;
  if (doc.sections.some((s) => s && s.sectionId === PINNED_SECTION_ID)) return doc;
  const sec = pinnedSection(pins, doc);
  if (!sec) return doc;
  const sections = doc.sections.slice();
  const colo = sections.findIndex((s) => s && String(s.sectionId || '').startsWith('colophon.'));
  sections.splice(colo < 0 ? sections.length : colo, 0, sec);
  return { ...doc, sections };
}
