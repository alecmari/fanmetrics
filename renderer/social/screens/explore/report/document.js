// screens/explore/report/document.js — S9 · U10, THE DOCUMENT DESIGN SYSTEM
// (§2.5b) rendered as paginated print-preview pages.
//
// Pure HTML-string rendering. No `window.api`, no DOM, no await. This module
// turns ONE composed document (electron/v2/report/compose.js's ReportDocument)
// into the pages a reader sees on screen and, byte for byte, the pages that go
// into the PDF — `renderReportDocument` is what the preview draws AND what the
// export hands to `export:save`. One renderer, so WYSIWYG is structural rather
// than maintained.
//
// ═══════════════════════════════════════════════════════════════════════════
// "MODULAR BUT NOT FEELING MODULAR" — how the type system does it.
//
// The modularity is a capability; the OUTPUT is one authored document. Every
// section, whatever it contains, is dressed by ONE shared opener:
//
//     mono eyebrow      GROUP · SECTION          (kicker rung, uppercase)
//     Fraunces headline the answer-register sentence, verbatim
//     hairline rule     the same rule on every section, no exceptions
//     content          beneath, on the shared spacing ramp
//
// Nothing below invents a per-section heading treatment, and no section carries
// its own margin scale. That is the whole mechanism by which any 2 of the 13
// sections, in any combination, read as one document: they cannot differ,
// because there is only one dress in the file.
//
// THE HEADLINE IS THE ANSWER REGISTER. `section.headline.sentence` is the same
// sentence the section's HOME SCREEN prints (E-2), composed by the read model,
// never re-worded here. A section with no headline gets its label at the same
// rung rather than a fabricated sentence.
//
// EMPTY AND UNAVAILABLE SECTIONS PRINT AT FULL DIGNITY. They keep the opener,
// the rule and the spacing; what changes is that the body is their REASON in
// owner language (E-7). They are never dropped to tidy the layout — dropping
// them is what would make the document ragged, since the at-a-glance contents
// and the colophon both still name them.
//
// BRIDGES ARE FACTUAL OR ABSENT. `section.bridgeBefore` is emitted by the
// engine ONLY from an intersection of real entity ids between two adjacent
// sections. This file prints the engine's line verbatim and composes nothing:
// silence over filler (§2.5b).
//
// PAGES ARE CONTENT, NEVER CHROME. Not one `.lg[data-glass]` appears below.
// Liquid Glass is the app's NAVIGATION material; a document page is the thing
// being navigated to, and glass on it would be the interface leaking into the
// artifact. The preset row and the "Edit sections" affordance in view.js carry
// the glass; these pages carry none, ever.
// ═══════════════════════════════════════════════════════════════════════════

import { escapeHtml, formatFullNumber } from '../../../lib.js';
import { renderBlock } from './blocks.js';
import { paginate, paginationFaults } from './derive.js';
import { fmtWindow, fmtDay, fmtSigned, fmtCount } from '../../../lib/passport-format.js';
import { platformBrandGlyph } from '../../../components/platform.js';
import { PLATFORM_IDENTITY, platformBrandHex } from '../../../platform-palette.js';

/** The eyebrow: Group · Section, sentence case (2026-09-25 u28 fix round: it
 *  was a mono uppercase kicker). Both halves come from the engine; the group
 *  id ("period") only gains its capital. */
function eyebrow(section) {
  const parts = [section.group, section.label].filter(Boolean).map(String)
    .map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p));
  return '<p class="rpt-eyebrow">' + parts.map((p) => escapeHtml(p)).join(' · ') + '</p>';
}

/**
 * The one shared section opener. Every section, every state, no exceptions —
 * with ONE addition (S9 follow-up): a CONTINUATION placement (the remainder of
 * a section too tall for its own sheet, see derive.js's `_splitSection`) gets
 * the mono eyebrow and the hairline rule same as always, but not a second copy
 * of the headline — the section already said its one answer-register sentence
 * on its first sheet, and repeating it on every following sheet would read as
 * the document restating itself. §2.5b names no continuation idiom, so this is
 * the decision this file records: mono eyebrow + "continued", nothing fancier.
 */
function opener(section) {
  const isContinuation = !!(section.continued && !section.continued.first);
  if (isContinuation) {
    return '<div class="rpt-cont-head">' + eyebrow(section) + '<p class="rpt-continued">continued</p><hr class="rpt-rule" /></div>';
  }
  const sentence = (section.headline && section.headline.sentence)
    ? String(section.headline.sentence)
    : String(section.label || 'This section');
  // B3 (live-qa send-back, owner audit 2026-08-27): this used to print
  // `String(section.headline.figure)` — a raw JS number, so a negative
  // six-figure delta rendered as `-2152506` here while the at-a-glance
  // page two pages earlier already prints the same class of figure through
  // `formatFullNumber` (see the L-3 note on renderAtAGlance below). One
  // document, one number-format convention.
  const figure = (section.headline && section.headline.figure != null)
    // u28 fix round: the figure says what it is — its caption (unit · window)
    // prints beside it, so no bare number stands under a headline.
    ? '<p class="rpt-headline-figure">' + escapeHtml(formatFullNumber(section.headline.figure))
      + (section.headline.caption ? ' <span class="rpt-headline-unit">' + escapeHtml(String(section.headline.caption)) + '</span>' : '')
      + '</p>'
    : '';
  return eyebrow(section)
    + '<h3 class="rpt-headline">' + escapeHtml(sentence) + '</h3>'
    + figure
    + '<hr class="rpt-rule" />';
}

/**
 * The scope line every section prints (E-5). It is a STRUCTURED field of the
 * honesty payload, not prose parsed out of the body, so it cannot be dropped by
 * a layout decision.
 */
function scopeStamp(section) {
  const h = section.honesty || {};
  const bits = [];
  if (h.scope) bits.push(escapeHtml(String(h.scope)));
  // Dates in words through passport-format (u28 fix round: it printed ISO).
  if (h.asOf) bits.push('as of ' + escapeHtml(fmtDay(String(h.asOf).slice(0, 10)) || String(h.asOf).slice(0, 10)));
  if (!bits.length) return '';
  return '<p class="rpt-scope">' + bits.join(' · ') + '</p>';
}

/**
 * The per-section honesty marks that must survive serialization (E-8):
 * orientation totals labelled, stale flags, counted-out-of limits. They print
 * with the section, not only in the colophon — a reader who reads one page must
 * see the caveats that page depends on.
 */
function honestyMarks(section) {
  const h = section.honesty || {};
  const rows = [];
  for (const o of (Array.isArray(h.orientationTotals) ? h.orientationTotals : [])) {
    rows.push({ k: (o && o.label) || 'Combined figure', v: (o && o.why) || '' });
  }
  for (const s of (Array.isArray(h.stale) ? h.stale : [])) {
    rows.push({ k: (s && s.what) || 'Stale', v: (s && s.why) || '' });
  }
  for (const l of (Array.isArray(h.limits) ? h.limits : [])) {
    const counted = (l && l.counted != null && l.of != null)
      ? String(l.counted) + ' of ' + String(l.of) + ' — ' : '';
    rows.push({ k: (l && l.what) || 'Counted', v: counted + ((l && l.why) || '') });
  }
  if (!rows.length) return '';
  return '<ul class="rpt-marks">' + rows.map((r) => '<li class="rpt-mark">'
    + '<span class="rpt-mark-k">' + escapeHtml(String(r.k)) + '</span> '
    + escapeHtml(String(r.v)) + '</li>').join('') + '</ul>';
}

/** The bridge line, printed verbatim from the engine or not at all. */
function bridge(section) {
  const b = section.bridgeBefore;
  if (!b || !b.line) return '';
  return '<p class="rpt-bridge">' + escapeHtml(String(b.line)) + '</p>';
}

/**
 * renderSection(section, { editable }) — one section, dressed.
 *
 * `editable` adds the IN-MARGIN remove affordance (§2.5b's "the preview IS the
 * interface"). It is OFF for the export render: an artifact must not carry the
 * interface that made it.
 */
export function renderSection(section, { editable = false } = {}) {
  const s = section && typeof section === 'object' ? section : {};
  const status = s.status === 'empty' || s.status === 'unavailable' ? s.status : 'ok';
  const body = status === 'ok'
    ? (Array.isArray(s.blocks) ? s.blocks : []).map(renderBlock).join('')
    : '<p class="rpt-reason">'
      + escapeHtml(String((s.reason && s.reason.why) || 'Nothing was captured for this section.'))
      + '</p>';

  // S9 follow-up: a section split across sheets (derive.js's `_splitSection`)
  // renders as several PLACEMENTS sharing one `sectionId`. The evidentiary
  // furniture — the scope stamp and the per-section honesty marks — belongs to
  // the section as a WHOLE, not to any one sheet of it, so it prints once, on
  // the FIRST placement, rather than restating an "as of" line on every
  // continuation sheet.
  const isFirst = !s.continued || s.continued.first;
  const isLast = !s.continued || s.continued.last;

  // The mandatory colophon carries no remove control — there is no code path
  // that removes it, so offering one would be a dead affordance. A
  // continuation placement carries no remove control either: removing a
  // section removes ALL of it, and the control already sits on the sheet the
  // section opens on.
  const margin = (editable && !s.mandatory && isFirst)
    ? '<div class="rpt-margin">'
      + '<button type="button" class="rpt-remove" data-action="x-rpt-remove"'
      + ' data-id="' + escapeHtml(String(s.sectionId || '')) + '"'
      + ' aria-label="Remove ' + escapeHtml(String(s.label || 'this section')) + ' from the report">'
      + '<span aria-hidden="true">×</span></button>'
      + '</div>'
    : '';

  return (isFirst ? bridge(s) : '')
    + '<article class="rpt-section rpt-' + escapeHtml(status)
    + '" data-section-id="' + escapeHtml(String(s.sectionId || ''))
    + '" data-unit="' + escapeHtml(s.unit === 'half' ? 'half' : 'full') + '"'
    + (s.continued ? ' data-continued="' + escapeHtml(String(s.continued.index + 1)) + '/'
      + escapeHtml(String(s.continued.count)) + '"' : '')
    + '>'
    + margin
    + '<div class="rpt-section-body">'
    + opener(s)
    + (isFirst ? scopeStamp(s) : '')
    + '<div class="rpt-content">' + body + '</div>'
    // 2026-09-27 (u28 integration): the colophon's own Methods & limits block
    // already lists these marks; printing them again under it doubled them.
    + (isLast && !String(s.sectionId || '').startsWith('colophon.') ? honestyMarks(s) : '')
    + '</div>'
    + '</article>';
}

/**
 * The COVER — designed, not a form dump (§2.5b), rebuilt to DESIGN-1.6 §5.7
 * (2026-09-25 optimize-16 w2b2, u28). US Letter, fixed print palette:
 *   tenant top-left and "Weekly artist report · page 1 of N";
 *   the artist name, the one Fraunces display line;
 *   the period line ("Aug 22 – Sep 21 (30 days)");
 *   one brief sentence WITH ITS CAVEAT INLINE (cover.brief, weekly only);
 *   2×2 figures, each label · value · unit (the engine's caption) · window
 *     line, and the per-figure source-date line when a source ends early;
 *   the engine's notes (e.g. why all-time totals are not here), italic;
 *   "Where these numbers come from": Source · Data through · Captured · How,
 *     from stored provenance (cover.provenance);
 *   the footer (cover.footer).
 * Org identity renders as the TENANT mark, never the product brand
 * (CLAUDE.md). Every string is the engine's or a date formatted here.
 */
const COVER_KIND_WORDS = Object.freeze({
  weekly: 'Weekly artist report',
  monthly: '30-day artist report',
  quarterly: '90-day artist report',
  release: 'Release recap',
  pitching: 'Pitching recap',
  summary: 'Weekly summary',
  answers: 'Question answers',
});

function _coverPeriod(c) {
  if (c.windowStart && c.windowEnd && Number(c.windowDays) > 0) {
    return fmtWindow(c.windowStart, c.windowEnd) + ' (' + c.windowDays + (Number(c.windowDays) === 1 ? ' day)' : ' days)');
  }
  if (c.windowStart && c.windowEnd) return fmtWindow(c.windowStart, c.windowEnd);
  return c.datasetClock ? 'All captures, through ' + fmtDay(String(c.datasetClock).slice(0, 10)) : 'All captures';
}

/** Most rows "Where these numbers come from" prints on the cover. */
export const COVER_PROVENANCE_ROWS = 4;

/**
 * coverProvenanceRows(rows) → [{ labels, throughText, capturedText, howText }]
 * (pure; exported for tests). 2026-09-25 u28 fix round: one row per SOURCE made
 * the cover run ~23% past a Letter sheet (11 sources for Elias Thorne). Sources
 * whose three facts are identical share one row, their names listed; when more
 * than four distinct rows remain, the last row carries the rest by name with
 * "dates differ; each section states its own".
 */
export function coverProvenanceRows(rows) {
  const groups = [];
  const byKey = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    const through = String(r.throughText || 'unknown');
    const captured = String(r.capturedText || 'not recorded');
    const how = String(r.howText || 'not recorded');
    const k = through + '\u0001' + captured + '\u0001' + how;
    if (!byKey.has(k)) {
      const g = { labels: [], throughText: through, capturedText: captured, howText: how };
      byKey.set(k, g);
      groups.push(g);
    }
    byKey.get(k).labels.push(String(r.label || ''));
  }
  if (groups.length <= COVER_PROVENANCE_ROWS) return groups;
  const keep = groups.slice(0, COVER_PROVENANCE_ROWS - 1);
  const rest = groups.slice(COVER_PROVENANCE_ROWS - 1);
  keep.push({
    labels: rest.flatMap((g) => g.labels),
    throughText: 'dates differ',
    capturedText: 'dates differ',
    howText: 'each section states its own sources',
  });
  return keep;
}

function _coverProvenance(c) {
  const rows = coverProvenanceRows(c.provenance);
  if (!rows.length) return '';
  return '<section class="rpt-cover-prov" aria-label="Where these numbers come from">'
    + '<h3 class="rpt-cover-prov-title">Where these numbers come from</h3>'
    + '<table class="rpt-table rpt-cover-prov-table"><thead><tr>'
    + '<th scope="col" class="rpt-th">Source</th><th scope="col" class="rpt-th">Data through</th>'
    + '<th scope="col" class="rpt-th">Captured</th><th scope="col" class="rpt-th">How</th>'
    + '</tr></thead><tbody>'
    + rows.map((r) => '<tr>'
      + '<th scope="row" class="rpt-td rpt-cover-prov-names">' + escapeHtml(r.labels.filter(Boolean).join(', ')) + '</th>'
      + '<td class="rpt-td">' + escapeHtml(r.throughText) + '</td>'
      + '<td class="rpt-td">' + escapeHtml(r.capturedText) + '</td>'
      + '<td class="rpt-td">' + escapeHtml(r.howText) + '</td>'
      + '</tr>').join('')
    + '</tbody></table></section>';
}

export function renderCover(cover, _sections, opts = {}) {
  const c = cover && typeof cover === 'object' ? cover : {};
  const o = opts && typeof opts === 'object' ? opts : {};
  const persona = c.personaMissing
    ? '<p class="rpt-cover-scope">The persona this report was scoped to no longer exists, '
      + 'so these figures cover the whole artist.</p>'
    : (c.personaName
      ? '<p class="rpt-cover-scope">' + escapeHtml(String(c.personaName)) + '</p>'
      : '');
  const tenant = o.orgName || c.orgId || '';
  const kind = COVER_KIND_WORDS[o.preset || c.preset] || 'Artist report';
  const pageOf = Number(o.pageCount) > 0 ? ' · page 1 of ' + o.pageCount : '';
  const brief = c.brief && c.brief.sentence
    ? '<p class="rpt-cover-brief">' + escapeHtml(String(c.brief.sentence)) + '</p>' : '';
  const footer = c.footer
    ? '<p class="rpt-cover-clock">' + escapeHtml(String(c.footer)) + '</p>'
    : (c.datasetClock
      ? '<p class="rpt-cover-clock">from captures through ' + escapeHtml(fmtDay(String(c.datasetClock).slice(0, 10), { year: 'always' })) + '</p>'
      : '<p class="rpt-cover-clock">no capture clock was recorded for this report</p>');

  return '<div class="rpt-cover">'
    + '<div class="rpt-cover-top">'
    + '<p class="rpt-cover-org">' + escapeHtml(String(tenant)) + '</p>'
    + '<p class="rpt-cover-kind">' + escapeHtml(kind + pageOf) + '</p>'
    + '</div>'
    + '<h2 class="rpt-cover-artist">'
    + escapeHtml(String(c.artistName || 'This artist')) + '</h2>'
    + '<p class="rpt-cover-period">' + escapeHtml(_coverPeriod(c)) + '</p>'
    + persona
    + (c.compositionName
      ? '<p class="rpt-cover-name">' + escapeHtml(String(c.compositionName)) + '</p>' : '')
    + brief
    + coverFigures(c)
    + coverNotes(c, o.screen === true)
    + _coverProvenance(c)
    + footer
    + '</div>';
}

/** Most headline figures the cover carries (a 2×2 grid, w2b2 u28); mirrors
 *  compose.js's COVER_FIGURE_CAP as a second guard so a malformed payload can
 *  never flood the cover. */
export const COVER_FIGURE_CAP = 4;

/**
 * THE COVER'S FIGURES ARE THE ENGINE'S (2026-09-25 optimize-16 w0r, r4-report).
 *
 * Before: this re-derived the cover from `sections[].headline.figure` in arc
 * order, so Spotify's ALL-TIME 303,422 ("Totals & trends") printed under
 * "last 90 days" and under "Weekly", and a 7-day figure printed under a 90-day
 * period. The engine (compose.js `_coverVerdict`) is the one place that
 * decides which figures belong to the report period; it hands them over as
 * `cover.figures`, each with its `caption` ("streams gained · last 90 days",
 * or "Spotify streams · all-time" on an all-captures report). This prints
 * exactly those, with the caption, and nothing else:
 *   - each figure's `sourceNote` (r4 fix round) prints under it when a
 *     service it reads from ends before the cover's date (DESIGN §5.7);
 *   - no `cover.figures` → no figure block (absent stays absent, never 0);
 *   - a figure with no caption is refused (a number must say what it is);
 *   - a real 0 prints as 0.
 */
function _figWindow(f) {
  const w = f && f.window ? f.window : null;
  // A reading (the week's same-source tiles): its date is "as of", and its
  // comparison is already the caption ("Up 362 (16.5%) since Sep 12 · …").
  if (f && f.basis === 'reading') return w && w.end ? 'as of ' + fmtDay(w.end) : '';
  if (w && w.start && w.end) return fmtWindow(w.start, w.end) + (w.days ? ' (' + w.days + ' days)' : '');
  if (w && w.end) return 'as of ' + fmtDay(w.end);
  return '';
}

function coverFigures(cover) {
  const list = Array.isArray(cover && cover.figures) ? cover.figures : [];
  const picks = [];
  for (const f of list) {
    if (picks.length >= COVER_FIGURE_CAP) break;
    if (!f || f.figure == null) continue;
    const n = Number(f.figure);
    if (!Number.isFinite(n)) continue;
    // §5.7: the cover refuses a figure without a unit and a window.
    const caption = f.caption ? String(f.caption) : '';
    if (!caption || !f.unit) continue;
    const windowLine = _figWindow(f);
    if (!windowLine && f.basis !== 'lifetime') continue;
    const sourceNote = typeof f.sourceNote === 'string' ? f.sourceNote.trim() : '';
    picks.push({ label: f.label, figure: n, valueText: typeof f.valueText === 'string' && f.valueText ? f.valueText : null, caption, windowLine, sourceNote });
  }
  if (!picks.length) return '';
  return '<dl class="rpt-cover-figs" data-count="' + picks.length + '">'
    + picks.map((f) => '<div class="rpt-cover-fig">'
      + '<dt class="rpt-cover-fig-label">' + escapeHtml(String(f.label || '')) + '</dt>'
      // A reading prints the serializer's own value text (≈ on a rounded one).
      + '<dd class="rpt-cover-fig-num">' + escapeHtml(f.valueText || formatFullNumber(f.figure)) + '</dd>'
      // r4 fix round: "all-time" is one word on the cover — a non-breaking
      // hyphen (U+2011) keeps a narrow column from printing "all-" / "time".
      + '<dd class="rpt-cover-fig-line rpt-cover-fig-unit">' + escapeHtml(f.caption.replace(/\ball-time\b/g, 'all\u2011time')) + '</dd>'
      + (f.windowLine ? '<dd class="rpt-cover-fig-line">' + escapeHtml(f.windowLine) + '</dd>' : '')
      + (f.sourceNote ? '<dd class="rpt-cover-fig-line rpt-cover-fig-src">' + escapeHtml(f.sourceNote) + '</dd>' : '')
      + '</div>').join('')
    + '</dl>';
}

/** The engine's plain note line(s): why a figure is not on the cover. */
function coverNotes(cover, onScreen = false) {
  const notes = Array.isArray(cover && cover.figureNotes) ? cover.figureNotes : [];
  const lines = notes.filter((n) => typeof n === 'string' && n.trim());
  if (!lines.length) return '';
  // 1.7 U12: one paragraph, not a stack of italic sentences — the sources
  // table below owns "data through" facts; these notes say only what is absent.
  const text = lines.map((n) => escapeHtml(n.trim())).join(' ');
  // On the screen preview the notes fold behind one line ("Cover notes"); the
  // printed/exported sheet keeps them as plain text — a PDF cannot expand.
  if (onScreen) {
    return '<details class="rpt-cover-fold"><summary class="rpt-cover-fold-sum">Cover notes'
      + '<span class="rpt-cover-fold-n">' + lines.length + '</span></summary>'
      + '<p class="rpt-cover-scope rpt-cover-note">' + text + '</p></details>';
  }
  return '<p class="rpt-cover-scope rpt-cover-note">' + text + '</p>';
}

/**
 * The AT-A-GLANCE page — auto-included at >= 4 printable sections and OMITTED
 * below that, by the engine's own decision (`atAGlance: null` means "omit the
 * page", never "empty page"). This renderer never synthesizes one: a
 * two-section report opens straight into its first section, as designed.
 *
 * One line per section in the answer register, doubling as the contents.
 */
export function renderAtAGlance(glance) {
  const entries = (glance && Array.isArray(glance.entries)) ? glance.entries : [];
  if (!entries.length) return '';
  return '<div class="rpt-glance">'
    + '<p class="rpt-eyebrow">At a glance</p>'
    + '<hr class="rpt-rule" />'
    + '<ol class="rpt-glance-list">' + entries.map((e) => '<li class="rpt-glance-row">'
      + '<span class="rpt-glance-label">' + escapeHtml(String((e && e.label) || '')) + '</span>'
      + '<span class="rpt-glance-sentence">' + escapeHtml(String((e && e.sentence) || '')) + '</span>'
      // L-3 (cold-usability send-back, owner audit 2026-08-27): this used to
      // print `String(e.figure)` — a raw JS number, so a negative six-figure
      // delta rendered as `-2152506` here while the section table two pages
      // later prints the same class of number through `formatFullNumber`
      // (`-2,152,506`, blocks.js's own house formatter). One document, one
      // number-format convention; this is the only site in the file that had
      // drifted from it.
      + ((e && e.figure != null)
        ? '<span class="rpt-glance-figure">' + escapeHtml(formatFullNumber(e.figure)) + '</span>' : '')
      + '</li>').join('') + '</ol>'
    + '</div>';
}

/**
 * THE REFUSAL (§2.5b's composition law, renderer side).
 *
 * The engine refuses rather than emitting a cover and a colophon wrapped around
 * nothing. This prints that typed refusal in the same register as an
 * unanswerable answer — its `why`, and what it TRIED, each section with its own
 * reason. It is never softened into "no data": the reader picked those sections
 * and is owed an account of each one.
 */
export function renderRefusal(refusal) {
  const r = refusal && typeof refusal === 'object' ? refusal : {};
  const tried = Array.isArray(r.sections) ? r.sections : [];
  return '<div class="rpt-refusal" role="status" data-refusal="'
    + escapeHtml(String(r.reason || 'nothing-to-compose')) + '">'
    + '<p class="rpt-eyebrow">No document</p>'
    + '<h3 class="rpt-headline">' + escapeHtml(String(r.why || 'There is nothing to report yet.')) + '</h3>'
    + '<hr class="rpt-rule" />'
    + (tried.length
      ? '<ul class="rpt-refusal-list">' + tried.map((s) => '<li class="rpt-refusal-row">'
        + '<span class="rpt-mark-k">' + escapeHtml(String((s && s.label) || (s && s.sectionId) || '')) + '</span> '
        + escapeHtml(String((s && s.reason && s.reason.why) || (s && s.why) || ''))
        + '</li>').join('') + '</ul>'
      : '')
    + '</div>';
}

function page(kind, index, inner, { editable }) {
  return '<section class="rpt-page rpt-page--' + escapeHtml(kind) + '"'
    + ' data-page="' + escapeHtml(String(index)) + '"'
    + ' data-page-kind="' + escapeHtml(kind) + '"'
    + (editable ? ' data-editable="1"' : '')
    + '>' + inner
    + '<p class="rpt-folio" aria-hidden="true">' + escapeHtml(String(index + 1)) + '</p>'
    + '</section>';
}

/**
 * The "+ Add section" SEAM (§2.5b: the preview is the interface).
 *
 * One seam between every pair of sections and one after the last, each carrying
 * the arc position it would insert at, so picking a section from the catalog it
 * opens lands it where the reader pointed — subject, still, to the canonical
 * arc, which is the system's and not the reader's (the seam chooses WHAT, the
 * engine chooses WHERE).
 */
function seam(afterId) {
  return '<div class="rpt-seam">'
    + '<button type="button" class="rpt-seam-btn" data-action="x-rpt-add-here"'
    + ' data-after="' + escapeHtml(String(afterId || '')) + '">'
    + '+ Add section</button>'
    + '</div>';
}

// ═══════════════════════════════════════════════════════════════════════════
// MEETING PAGES (deck-17 · U5). The weekly report prints the team's meeting
// order (streaming → social posts → followers) right after the cover, from the
// SAME `doc.deck.slides` Present draws, so the figures cannot differ. Static
// SVG/HTML, no motion. Every figure is a field the slide already carries (the
// renderer computes bar widths and line positions, nothing else); a thumbnail
// prints only when the slide holds a warmed `coverSrc`, otherwise a platform
// logo tile. Pure: no window.api, no DOM. Section pages keep ARC_ORDER.
// ═══════════════════════════════════════════════════════════════════════════

/** Slide kinds the meeting run prints, in the deck's own meeting order (deck.js meetingRank). */
export const MEETING_ORDER = [
  'stream-total', 'streaming-platforms', 'release', 'top-songs',
  'stream-cumulative', 'stream-weekly-spike', 'stream-songs',
  'trend', 'geography',
  'posts-recent', 'best-post', 'post-history', 'post-comments',
  'followers-board',
];
const MEETING_GROUP = {
  'stream-total': 'Streaming', 'streaming-platforms': 'Streaming', release: 'Streaming', 'top-songs': 'Streaming',
  'stream-cumulative': 'Streaming', 'stream-weekly-spike': 'Streaming', 'stream-songs': 'Streaming',
  trend: 'Streaming', geography: 'Streaming',
  'posts-recent': 'Social posts', 'best-post': 'Social posts', 'post-history': 'Social posts', 'post-comments': 'Social posts',
  'followers-board': 'Followers',
};

/** The decks to print: the roster's `doc.decks` in the model's order, else the one `doc.deck`. */
function _decks(doc) {
  const list = doc && Array.isArray(doc.decks) && doc.decks.length ? doc.decks : [doc && doc.deck];
  return list.filter((d) => d && d.ok === true && Array.isArray(d.slides));
}

function _isWeekly(doc, preset) {
  return (preset || (doc && doc.cover && doc.cover.preset) || '') === 'weekly';
}

/** One deck's slides the meeting run prints, in meeting order (stable within a kind). */
function _deckSlides(deck) {
  return deck.slides
    .map((s, i) => ({ s, i, k: s ? MEETING_ORDER.indexOf(s.kind) : -1 }))
    // Per-service top-songs rankings are drill-downs; the combined ranking prints.
    .filter((x) => x.k >= 0 && !(x.s.kind === 'top-songs' && (x.s.platform || (x.s.mode && x.s.mode !== 'combined'))))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.s);
}

/** The deck slides the meeting run prints, in meeting order (stable within a kind). */
export function meetingSlides(doc, preset = '') {
  if (!_isWeekly(doc, preset)) return [];
  return [].concat(...(_decks(doc).map(_deckSlides)));
}

const _txt = (v) => (v == null ? '' : escapeHtml(String(v)));
const _n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const _pct = (v) => Math.max(0, Math.min(100, Math.round(v * 10) / 10));
const _r1 = (v) => Math.round(v * 10) / 10;
const _GREY = '#9aa0a8';
const _SAFE_COVER = /^(data:image\/|sa-cover:)/i;
const _SAFE_COVER_STANDALONE = /^data:image\//i;

function _first(o, keys) {
  for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k];
  return null;
}
function _signed(v) {
  const n = _n(v);
  if (n == null) return null;
  return fmtSigned(Math.round(n));
}
const _baseKey = (p) => String(p || '').replace(/_\d+$/, '');
const _hue = (platform) => platformBrandHex(_baseKey(platform)) || _GREY;
const _nameOf = (o) => _first(o, ['platformName', 'name', 'label', 'title']) || (o && o.platform ? (PLATFORM_IDENTITY[_baseKey(o.platform)] || {}).name : null) || null;

/** The platform's real logo (static SVG); a dimmed one for an excluded or stale service. */
function _logo(platform, size = 18, dim = false) {
  const key = _baseKey(platform);
  if (!key) return '';
  return '<span class="rpt-mtg-logo' + (dim ? ' rpt-mtg-logo--dim' : '') + '">' + platformBrandGlyph(key, size) + '</span>';
}

/** A warmed thumbnail, or null (export files only trust a data: image). */
function _cover(it, standalone) {
  const src = it && typeof it.coverSrc === 'string' ? it.coverSrc : '';
  return (standalone ? _SAFE_COVER_STANDALONE : _SAFE_COVER).test(src) ? src : null;
}

/** Thumbnail or the platform logo tile (never blank). */
function _thumb(it, standalone, big = false) {
  const src = _cover(it, standalone);
  const cls = 'rpt-mtg-thumb' + (big ? ' rpt-mtg-thumb--lg' : '');
  const hue = _hue(it && (it.basePlatform || it.platform));
  const type = it && it.typeWord ? '<span class="rpt-mtg-type">' + _txt(it.typeWord) + '</span>' : '';
  if (src) {
    return '<span class="' + cls + '"><img src="' + escapeHtml(src) + '" alt="" />'
      + '<span class="rpt-mtg-badge">' + _logo(it.basePlatform || it.platform, 14) + '</span>' + type + '</span>';
  }
  return '<span class="' + cls + ' ' + cls.split(' ')[0] + '--tile" style="background:' + hue + '22;border-color:' + hue + '66">'
    + _logo(it && (it.basePlatform || it.platform), big ? 28 : 22)
    + (it && it.captionLead ? '<span class="rpt-mtg-lead">' + _txt(it.captionLead) + '</span>' : '') + type + '</span>';
}

const _ICON = {
  views: '<path d="M1 8s2.6-5 7-5 7 5 7 5-2.6 5-7 5-7-5-7-5z" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2.2" fill="currentColor"/>',
  likes: '<path d="M8 13.5S2 9.8 2 6a3 3 0 0 1 6-1 3 3 0 0 1 6 1c0 3.8-6 7.5-6 7.5z" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  comments: '<path d="M2 3h12v8H7l-3 2.5V11H2z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
};
function _icon(key) {
  return _ICON[key] ? '<svg class="rpt-mtg-ico" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">' + _ICON[key] + '</svg>' : '';
}

function _chip(text, cls = '') {
  return text ? '<span class="rpt-mtg-chip' + (cls ? ' rpt-mtg-chip--' + cls : '') + '">' + _txt(text) + '</span>' : '';
}
/** Honesty wording as a small note behind an info mark, not a paragraph. */
function _info(text) {
  return text ? '<p class="rpt-mtg-info"><span class="rpt-mtg-i" aria-hidden="true">ⓘ</span> ' + _txt(text) + '</p>' : '';
}

function _hero(s) {
  const c = s.combined;
  const h = (c && c.valueText) || _first(s, ['valueText', 'hero', 'heroText', 'ratioText']);
  const unit = (c && [c.line, c.perWeekText].filter(Boolean).join(' · ')) || _first(s, ['unit', 'unitLine', 'caption']);
  const life = s.lifetime && s.lifetime.valueText ? s.lifetime.valueText : '';
  if (h == null && !life) return '';
  return '<div class="rpt-mtg-hero">'
    + '<div>' + (h != null ? '<p class="rpt-mtg-hero-num">' + _txt(h) + '</p>' : '')
    + (unit ? '<p class="rpt-mtg-hero-unit">' + _txt(unit) + '</p>' : '') + '</div>'
    + (life ? '<div class="rpt-mtg-life"><p class="rpt-mtg-hero-num rpt-mtg-hero-num--sm">' + _txt(life) + '</p><p class="rpt-mtg-hero-unit">lifetime</p></div>' : '')
    + '</div>';
}

/** One horizontal stacked bar: a segment per entry {value, hue}; widths are shares of the sum. */
function _stack(parts) {
  const live = parts.filter((p) => _n(p.value) != null && p.value > 0);
  const sum = live.reduce((a, p) => a + p.value, 0);
  if (!(sum > 0)) return '';
  let x = 0;
  const segs = live.map((p) => {
    const w = p.value / sum * 100;
    const out = '<rect x="' + _r1(x) + '" y="0" width="' + _r1(w) + '" height="10" fill="' + p.hue + '"><title>' + _txt(p.label || '') + '</title></rect>';
    x += w;
    return out;
  }).join('');
  return '<svg class="rpt-mtg-stack" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">' + segs + '</svg>';
}

/** Coverage as filled / hollow logo dots: one dot per service. */
function _coverage(rows, text) {
  if (!rows.length) return text ? '<p class="rpt-mtg-cov">' + _chip(text) + '</p>' : '';
  const dots = rows.map((r) => '<span class="rpt-mtg-dot' + (r.on ? '' : ' rpt-mtg-dot--off') + '" style="'
    + (r.on ? 'background:' + r.hue : 'border-color:' + r.hue) + '"></span>').join('');
  return '<p class="rpt-mtg-cov">' + dots + (text ? _chip(text) : '') + '</p>';
}

/** Services block: stacked gain bar + one row per service (dimmed logo when it has no gain). */
function _services(list) {
  const rows = list.filter((r) => r && typeof r === 'object').map((r) => {
    const key = _baseKey(r.platform);
    const gain = _n(r.gain);
    const included = r.included !== false && gain != null;
    return {
      key, name: _nameOf(r) || key, hue: _hue(key), included, gain,
      valueText: r.valueText && included ? r.valueText : (included ? _signed(gain) : null),
      span: r.spanText || r.perWeekText || null,
      through: r.throughText || (r.dataThrough ? 'through ' + r.dataThrough : null),
      status: r.statusText || null,
      life: r.lifetimeText || null,
    };
  });
  if (!rows.length) return '';
  const bar = _stack(rows.filter((r) => r.included).map((r) => ({ value: r.gain, hue: r.hue, label: r.name })));
  const lis = rows.map((r) => '<li class="rpt-mtg-row' + (r.included ? '' : ' rpt-mtg-row--dim') + '">'
    + '<span class="rpt-mtg-sw" style="background:' + r.hue + '"></span>' + _logo(r.key, 18, !r.included)
    + '<span class="rpt-mtg-label">' + _txt(r.name) + '</span>'
    + (r.span ? '<span class="rpt-mtg-note">' + _txt(r.span) + '</span>' : '')
    + (r.included ? '' : _chip(r.status || r.through || 'not captured'))
    + (r.through && r.included ? '<span class="rpt-mtg-note">' + _txt(r.through) + '</span>' : '')
    + '<span class="rpt-mtg-val">' + _txt(r.valueText || '—') + '</span></li>').join('');
  return bar + '<ul class="rpt-mtg-rows">' + lis + '</ul>';
}

function _streamBody(s) {
  const list = Array.isArray(s.rows) ? s.rows : (Array.isArray(s.segments) ? s.segments : (s.combined && Array.isArray(s.combined.breakdown) ? s.combined.breakdown : []));
  const cov = list.filter((r) => r && typeof r === 'object').map((r) => ({
    on: r.included !== false && _n(r.gain) != null, hue: _hue(r.platform),
  }));
  const chk = s.spotifyCheck ? (s.spotifyCheck.text || (s.spotifyCheck.valueText ? 'Spotify’s own 7-day figure: ' + s.spotifyCheck.valueText + ', a cross-check, not part of the total.' : '')) : '';
  return _hero(s)
    + _coverage(cov, (s.combined && s.combined.coverageText) || (s.coverage && s.coverage.text))
    + _services(list)
    + (chk ? _info(chk) : '')
    + (s.combined && s.combined.spanText ? _info(s.combined.spanText) : '');
}

/** stream-cumulative: the lifetime total over time (one line, real readings only). */
function _cumulativeBody(s) {
  const plot = s.plot || {};
  const pts = (Array.isArray(plot.total) ? plot.total : []).map((p) => ({ v: _n(p.y), x: _n(p.x) }));
  const cov = Array.isArray(s.coverage && s.coverage.dots) ? s.coverage.dots.map((d) => ({ on: !!d.filled, hue: _hue(d.platform) })) : [];
  const h = s.hero || {};
  return '<div class="rpt-mtg-hero"><div><p class="rpt-mtg-hero-num">' + _txt(h.valueText || '') + '</p>'
    + (h.label ? '<p class="rpt-mtg-hero-unit">' + _txt(h.label) + '</p>' : '') + '</div></div>'
    + _lineChart(pts, { startLabel: plot.rangeText ? plot.rangeText.split('–')[0] : '', endLabel: s.end && s.end.dateText ? s.end.dateText : '' })
    + _coverage(cov, s.coverage && s.coverage.text)
    + (plot.rangeText ? '<p class="rpt-mtg-sub">' + _txt(plot.rangeText) + (s.axisNote ? ' · ' + _txt(s.axisNote) : '') + '</p>' : '')
    + (s.reconcileText ? _info(s.reconcileText) : '');
}

/** stream-weekly-spike: this week against the usual week, as bars (one per calendar week). */
function _weeklyBody(s) {
  const h = s.hero || {};
  const weeks = Array.isArray(s.weeks) ? s.weeks : [];
  const n = weeks.length;
  const bw = n ? 100 / n : 0;
  const bars = weeks.map((w, i) => '<rect x="' + _r1(i * bw + bw * 0.12) + '" y="' + _r1(40 - (_n(w.heightPct) || 0) * 0.4) + '" width="' + _r1(bw * 0.76) + '" height="' + _r1((_n(w.heightPct) || 0) * 0.4)
    + '" fill="' + (w.current ? '#6b5bb0' : '#9aa0aa') + '"' + (w.partial ? ' opacity=".55"' : '') + '><title>' + _txt((w.label || '') + ' ' + (w.valueText || '')) + '</title></rect>').join('');
  const u = s.usual && _n(s.usual.medianPct) != null ? '<line x1="0" x2="100" y1="' + _r1(40 - s.usual.medianPct * 0.4) + '" y2="' + _r1(40 - s.usual.medianPct * 0.4) + '" stroke="#111827" stroke-width=".4"/>' : '';
  return '<div class="rpt-mtg-hero"><div><p class="rpt-mtg-hero-num">' + _txt(h.ratioText || '') + '</p>'
    + '<p class="rpt-mtg-hero-unit">' + _txt([h.unitText, h.gainText, h.weekText].filter(Boolean).join(' · ')) + '</p></div>'
    + (s.stateText ? '<div class="rpt-mtg-life">' + _chip(s.stateText) + '</div>' : '') + '</div>'
    + (n ? '<svg class="rpt-mtg-line" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true" style="height:38mm">' + bars + u + '</svg>' : '')
    + (s.usual && s.usual.medianText ? '<p class="rpt-mtg-sub">Usual week ' + _txt(s.usual.medianText) + ' (median of ' + _txt(s.usual.weeksUsed) + ' weeks)</p>' : '')
    + (s.coverage && s.coverage.text ? '<p class="rpt-mtg-cov">' + _chip(s.coverage.text) + '</p>' : '')
    + (h.label ? _info(h.label) : '');
}

/** stream-songs: each song's week against its own usual week. */
function _songsBaselineBody(s) {
  const rows = Array.isArray(s.rows) ? s.rows : [];
  return (s.weekText ? '<p class="rpt-mtg-sub">' + _txt(s.weekText) + '</p>' : '')
    + '<ul class="rpt-mtg-rows rpt-mtg-rows--songs">' + rows.map((r) => {
      const w = _pct(_n(r.barPct) != null ? r.barPct : 0);
      return '<li class="rpt-mtg-song"><span class="rpt-mtg-song-main"><span class="rpt-mtg-label">' + _txt(r.title) + '</span>'
        + '<span class="rpt-mtg-song-bar" style="width:' + w + '%"><svg class="rpt-mtg-stack" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="0" width="100" height="10" fill="#6b5bb0"/></svg></span></span>'
        + '<span class="rpt-mtg-val">' + _txt(r.valueText || '') + '</span>'
        + (r.chip && r.chip.text ? _chip(r.chip.text) : '') + '</li>';
    }).join('') + '</ul>'
    + (s.of > s.shown ? '<p class="rpt-mtg-sub">Top ' + _txt(s.shown) + ' of ' + _txt(s.of) + ' songs</p>' : '');
}

function _releaseBody(s) {
  const c = s.combined || {};
  return '<p class="rpt-mtg-sub">' + _txt([s.dateText, s.daysSinceText].filter(Boolean).join(' · ')) + '</p>'
    + _hero({ combined: { valueText: c.valueText, line: c.line, perWeekText: c.perWeekText }, lifetime: c.lifetime != null ? { valueText: _signed(c.lifetime).replace('+', '') } : null })
    + _services(Array.isArray(c.breakdown) ? c.breakdown : [])
    + (c.spotifyCheck && c.spotifyCheck.text ? _info(c.spotifyCheck.text) : '');
}

function _songsBody(s) {
  const rows = Array.isArray(s.rows) ? s.rows : [];
  const max = Math.max(0, ...rows.map((r) => Math.abs(_n(_first(r, ['value', 'gain', 'figure'])) || 0)));
  return '<ul class="rpt-mtg-rows rpt-mtg-rows--songs">' + rows.map((r) => {
    const v = _n(_first(r, ['value', 'gain', 'figure']));
    const bd = Array.isArray(r.breakdown) ? r.breakdown : [];
    const bar = bd.length
      ? _stack(bd.map((b) => ({ value: _n(b.gain), hue: _hue(b.platform), label: _nameOf(b) })))
      : (v != null && max > 0 ? _stack([{ value: Math.abs(v), hue: '#2f6df6' }]) : '');
    const w = v != null && max > 0 ? _pct(Math.abs(v) / max * 100) : 100;
    return '<li class="rpt-mtg-song"><span class="rpt-mtg-rank">' + _txt(r.rank != null ? r.rank : '') + '</span>'
      + '<span class="rpt-mtg-song-main"><span class="rpt-mtg-label">' + _txt(_first(r, ['title', 'name', 'label'])) + '</span>'
      + '<span class="rpt-mtg-song-bar" style="width:' + w + '%">' + bar + '</span>'
      + (r.basisText ? '<span class="rpt-mtg-note">' + _txt(r.basisText) + '</span>' : '')
      + '<span class="rpt-mtg-logos">' + bd.filter((b) => _n(b.gain) != null).map((b) => _logo(b.platform, 14)).join('') + '</span></span>'
      + '<span class="rpt-mtg-val">' + _txt(_first(r, ['valueText']) || _signed(v)) + '</span></li>';
  }).join('') + '</ul>';
}

/**
 * Static line chart. `pts` = [{v, label?, x?}] with v null = a gap (the line breaks,
 * nothing is joined across it). A dot marks every stored reading.
 */
function _lineChart(pts, { hue = '#2f6df6', startLabel = '', endLabel = '', floorZero = false } = {}) {
  const have = pts.filter((p) => _n(p.v) != null);
  if (have.length < 2) return '';
  const W = 200; const H = 44; const PADX = 3; const PADY = 5;
  const vs = have.map((p) => p.v);
  const hi = Math.max(...vs); const lo = floorZero ? Math.min(0, ...vs) : Math.min(...vs);
  const span = hi - lo || 1;
  const xs = pts.map((p) => _n(p.x));
  const useX = xs.every((x) => x != null) && Math.max(...xs) > Math.min(...xs);
  const x0 = useX ? Math.min(...xs) : 0; const xSpan = useX ? Math.max(...xs) - x0 : Math.max(1, pts.length - 1);
  const px = (p, i) => _r1(PADX + ((useX ? p.x - x0 : i) / xSpan) * (W - 2 * PADX));
  const py = (v) => _r1(H - PADY - ((v - lo) / span) * (H - 2 * PADY));
  const runs = []; let run = [];
  pts.forEach((p, i) => {
    if (_n(p.v) == null || p.gapBefore) { if (run.length) runs.push(run); run = []; }
    if (_n(p.v) != null) run.push({ x: px(p, i), y: py(p.v) });
  });
  if (run.length) runs.push(run);
  const lines = runs.filter((r) => r.length > 1).map((r) => '<polyline fill="none" stroke="' + hue + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="'
    + r.map((q) => q.x + ',' + q.y).join(' ') + '"/>').join('');
  const dots = [].concat(...runs).map((q) => '<circle cx="' + q.x + '" cy="' + q.y + '" r="1.9" fill="#fff" stroke="' + hue + '" stroke-width="1.2"/>').join('');
  return '<div class="rpt-mtg-chart"><svg class="rpt-mtg-line" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">'
    + '<line x1="0" y1="' + (H - 1) + '" x2="' + W + '" y2="' + (H - 1) + '" stroke="#e3e5e9" stroke-width=".6"/>' + lines + dots + '</svg>'
    + (startLabel || endLabel ? '<p class="rpt-mtg-axis"><span>' + _txt(startLabel) + '</span><span>' + _txt(endLabel) + '</span></p>' : '')
    + '</div>';
}

function _dayMs(v) {
  const t = Date.parse(String(v || '').slice(0, 10) + 'T12:00:00Z');
  return Number.isFinite(t) ? t : null;
}

function _trendBody(s) {
  const raw = Array.isArray(s.points) ? s.points : [];
  const pts = raw.map((p) => ({ v: _n(_first(p, ['value', 'y', 'total'])), x: _dayMs(_first(p, ['date', 'day', 'x'])) }));
  return _hero(s) + _lineChart(pts, { startLabel: s.startLabel, endLabel: s.endLabel }) + (s.rangeText ? '<p class="rpt-mtg-sub">' + _txt(s.rangeText) + '</p>' : '');
}

/** Cumulative-total style slides (U2): a `points` line of {date,total|value}. */
function _genericBody(s) {
  const raw = Array.isArray(s.points) ? s.points : (Array.isArray(s.series) ? s.series : []);
  const pts = raw.map((p) => ({ v: _n(p && typeof p === 'object' ? _first(p, ['total', 'value', 'y', 'gain']) : p), x: _dayMs(p && _first(p, ['date', 'day', 'x'])) }));
  const rows = ['rows', 'items', 'tiles', 'platforms', 'songs'].map((k) => (Array.isArray(s[k]) ? s[k] : null)).filter(Boolean)[0] || [];
  const chips = (Array.isArray(s.chips) ? s.chips : []).map((c) => _chip(c && c.text != null ? c.text : c)).join('');
  const max = Math.max(0, ...rows.map((r) => Math.abs(_n(_first(r || {}, ['gain', 'value', 'figure', 'count'])) || 0)));
  const lis = rows.filter((r) => r && typeof r === 'object').map((r) => {
    const v = _n(_first(r, ['gain', 'value', 'figure', 'count']));
    const hue = _hue(r.platform);
    const dim = r.dimmed || r.excluded || r.stale || r.included === false;
    return '<li class="rpt-mtg-row' + (dim ? ' rpt-mtg-row--dim' : '') + '">'
      + (r.platform ? _logo(r.platform, 18, !!dim) : '')
      + '<span class="rpt-mtg-label">' + _txt(_nameOf(r) || _first(r, ['text'])) + '</span>'
      + (v != null && max > 0 ? '<span class="rpt-mtg-hbar"><span style="width:' + _pct(Math.abs(v) / max * 100) + '%;background:' + (r.platform ? hue : '#2f6df6') + '"></span></span>' : '')
      + (_first(r, ['chip', 'chipText', 'ratioText', 'statusText']) ? _chip(_first(r, ['chip', 'chipText', 'ratioText', 'statusText'])) : '')
      + (_first(r, ['sinceText', 'deltaText', 'note']) ? '<span class="rpt-mtg-note">' + _txt(_first(r, ['sinceText', 'deltaText', 'note'])) + '</span>' : '')
      + '<span class="rpt-mtg-val">' + _txt(_first(r, ['valueText', 'gainText', 'countText']) != null ? _first(r, ['valueText', 'gainText', 'countText']) : (v != null ? fmtCount(v) : '')) + '</span></li>';
  }).join('');
  return _hero(s) + (chips ? '<p class="rpt-mtg-chips">' + chips + '</p>' : '')
    + _lineChart(pts, { startLabel: s.startLabel, endLabel: s.endLabel })
    + (lis ? '<ul class="rpt-mtg-rows">' + lis + '</ul>' : '');
}

function _geoBody(s) {
  const rows = Array.isArray(s.rows) ? s.rows : [];
  const max = Math.max(0, ...rows.map((r) => _n(r.value) || 0));
  const hue = s.platform ? _hue(s.platform) : '#2f6df6';
  return (s.asOfText ? '<p class="rpt-mtg-sub">' + _logo(s.platform, 16) + ' ' + _txt(s.asOfText) + '</p>' : '')
    + '<ul class="rpt-mtg-rows">' + rows.map((r) => '<li class="rpt-mtg-row"><span class="rpt-mtg-label">' + _txt(r.name) + '</span>'
      + '<span class="rpt-mtg-hbar"><span style="width:' + (max > 0 ? _pct((_n(r.value) || 0) / max * 100) : 0) + '%;background:' + hue + '"></span></span>'
      + '<span class="rpt-mtg-val">' + _txt(r.valueText) + '</span></li>').join('') + '</ul>';
}

function _bestBody(s) {
  return '<div class="rpt-mtg-hero"><div><p class="rpt-mtg-hero-num">' + _txt(s.heroText) + '</p><p class="rpt-mtg-hero-unit">' + _txt(s.unitLine) + '</p></div>'
    + (s.ratioText ? '<div class="rpt-mtg-life">' + _chip(s.ratioText, 'up') + '</div>' : '') + '</div>'
    + '<p class="rpt-mtg-sub">' + _logo(s.platform, 16) + ' ' + _txt(s.reference) + '</p>'
    + (s.caption ? '<p class="rpt-mtg-quote">' + _txt(s.caption) + '</p>' : '')
    + (s.basisText ? _info(s.basisText) : '');
}

function _delta(f) {
  return f.deltaText ? '<span class="rpt-mtg-delta rpt-mtg-delta--' + _txt(f.deltaDir || 'none') + '">' + _txt(f.deltaText)
    + (f.sinceText ? ' <span class="rpt-mtg-note">' + _txt(f.sinceText) + '</span>' : '') + '</span>' : '';
}

function _postsRecentBody(s, standalone) {
  // The printed report lists every new post (`allPosts`); Present shows six.
  const full = Array.isArray(s.allPosts) && s.allPosts.length;
  const posts = full ? s.allPosts : (Array.isArray(s.posts) ? s.posts : []);
  const more = full ? Math.max(0, (s.total || 0) - posts.length) : s.moreCount;
  const tiles = posts.map((p) => {
    const figs = Array.isArray(p.figures) ? p.figures : [];
    const figHtml = figs.length
      ? figs.map((f) => '<li class="rpt-mtg-fig">' + _icon(f.key) + '<span class="rpt-mtg-fig-v">' + _txt(f.valueText) + '</span>'
        + '<span class="rpt-mtg-fig-k">' + _txt(f.label) + '</span>' + _delta(f) + '</li>').join('')
      : '<li class="rpt-mtg-fig rpt-mtg-fig--none">not captured</li>';
    return '<li class="rpt-mtg-post">' + _thumb(p, standalone)
      + '<div class="rpt-mtg-post-main"><p class="rpt-mtg-post-cap">' + _logo(p.basePlatform || p.platform, 14) + ' ' + _txt(p.caption || p.platformName || '')
      + '</p><p class="rpt-mtg-note">' + _txt([p.platformName, p.publishedText].filter(Boolean).join(' · ')) + '</p>'
      + '<ul class="rpt-mtg-figs">' + figHtml + '</ul></div></li>';
  }).join('');
  return '<ul class="rpt-mtg-posts">' + tiles + '</ul>'
    + (more ? '<p class="rpt-mtg-note">' + _txt('+' + more + ' more') + '</p>' : '');
}

function _historyChart(sr) {
  const runs = Array.isArray(sr.runs) && sr.runs.length ? sr.runs : [sr.points || []];
  const W = 200; const H = 44; const PX = 4; const PY = 6;
  const hue = sr.key === 'likes' ? '#d6336c' : '#2f6df6';
  const pt = (p) => ({ x: _r1(PX + (_n(p.fx) != null ? p.fx : 0) * (W - 2 * PX)), y: _r1(H - PY - (_n(p.fy) != null ? p.fy : 0) * (H - 2 * PY)) });
  const lines = runs.filter((r) => r.length > 1).map((r) => '<polyline fill="none" stroke="' + hue + '" stroke-width="1.6" stroke-linejoin="round" points="'
    + r.map((p) => { const q = pt(p); return q.x + ',' + q.y; }).join(' ') + '"/>').join('');
  const dots = [].concat(...runs).map((p) => { const q = pt(p); return '<circle cx="' + q.x + '" cy="' + q.y + '" r="2" fill="#fff" stroke="' + hue + '" stroke-width="1.3"/>'; }).join('');
  const pts = sr.points || [].concat(...runs);
  const first = pts[0]; const last = pts[pts.length - 1];
  return '<div class="rpt-mtg-multi"><p class="rpt-mtg-multi-k">' + _icon(sr.key) + _txt(sr.label) + '</p>'
    + '<p class="rpt-mtg-multi-v">' + _txt(sr.hero && sr.hero.valueText) + (sr.deltaText ? ' <span class="rpt-mtg-delta rpt-mtg-delta--' + _txt(sr.deltaDir || 'none') + '">' + _txt(sr.deltaText) + '</span>' : '') + '</p>'
    + '<p class="rpt-mtg-note">' + _txt(sr.was && sr.was.text) + '</p>'
    + '<svg class="rpt-mtg-line" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">'
    + '<line x1="0" y1="' + (H - 1) + '" x2="' + W + '" y2="' + (H - 1) + '" stroke="#e3e5e9" stroke-width=".6"/>' + lines + dots + '</svg>'
    + '<p class="rpt-mtg-axis"><span>' + _txt(first && first.dayText) + '</span><span>' + _txt(last && last.dayText) + '</span></p>'
    + (sr.broken ? '<p class="rpt-mtg-note">gap over 10 days: line not joined</p>' : '') + '</div>';
}

function _postHistoryBody(s, standalone) {
  const posts = Array.isArray(s.posts) ? s.posts : [];
  return '<div class="rpt-mtg-hist">' + posts.map((p) => '<section class="rpt-mtg-hist-post">'
    + '<div class="rpt-mtg-hist-head">' + _thumb(p, standalone)
    + '<div><p class="rpt-mtg-post-cap">' + _txt(p.caption || p.platformName || '') + '</p>'
    + '<p class="rpt-mtg-note">' + _txt([p.platformName, p.publishedText, p.captureCount ? p.captureCount + ' captures' : null, p.firstDayText && p.lastDayText ? p.firstDayText + ' → ' + p.lastDayText : null].filter(Boolean).join(' · ')) + '</p></div></div>'
    + '<div class="rpt-mtg-multis">' + (Array.isArray(p.series) ? p.series.map(_historyChart).join('') : '') + '</div></section>').join('') + '</div>';
}

function _commentsBody(s, standalone) {
  const list = Array.isArray(s.comments) ? s.comments : [];
  return '<ul class="rpt-mtg-comments">' + list.map((c) => '<li class="rpt-mtg-comment">'
    // The warmed cover lands on the comment row (present/adapter COVER_KINDS), not on its post.
    + _thumb(c.post ? { ...c.post, coverSrc: c.coverSrc || c.post.coverSrc } : { coverSrc: c.coverSrc, platform: c.platform, basePlatform: c.basePlatform }, standalone)
    + '<div><p class="rpt-mtg-quote">“' + _txt(c.text) + '”</p>'
    + '<p class="rpt-mtg-note">' + _logo(c.basePlatform || c.platform, 14) + ' ' + _txt([c.author, c.postedText].filter(Boolean).join(' · '))
    + ' <span class="rpt-mtg-fig">' + _icon('likes') + '<span class="rpt-mtg-fig-v">' + _txt(c.likesText) + '</span></span></p></div></li>').join('') + '</ul>';
}

function _followersBody(s) {
  const rows = Array.isArray(s.rows) ? s.rows : [];
  const lis = rows.map((r) => {
    const dim = !!r.dimmed;
    const hue = _hue(r.platform);
    const bp = _n(r.barPct); const up = _n(r.usualPct);
    const bar = bp != null
      ? '<svg class="rpt-mtg-div" viewBox="-100 0 200 10" preserveAspectRatio="none" aria-hidden="true">'
        + '<rect x="-100" y="3" width="200" height="4" fill="#eceef1"/>'
        + '<rect x="' + (bp >= 0 ? 0 : _r1(bp)) + '" y="1.5" width="' + _r1(Math.abs(bp)) + '" height="7" fill="' + hue + '"/>'
        + (up != null ? '<line x1="' + _r1(up) + '" y1="0" x2="' + _r1(up) + '" y2="10" stroke="#16181d" stroke-width="1.2"/>' : '')
        + '<line x1="0" y1="0" x2="0" y2="10" stroke="#9aa0a8" stroke-width=".8"/></svg>'
      : '';
    const verdictCls = r.verdict === 'above' ? 'up' : r.verdict === 'below' ? 'down' : '';
    return '<li class="rpt-mtg-frow' + (dim ? ' rpt-mtg-row--dim' : '') + '">'
      + _logo(r.platform, 22, dim)
      + '<span class="rpt-mtg-fname"><span class="rpt-mtg-label">' + _txt(r.platformName || r.platform) + '</span><span class="rpt-mtg-note">' + _txt(r.noun || '') + '</span></span>'
      + '<span class="rpt-mtg-val rpt-mtg-mono">' + _txt(r.valueText) + '</span>'
      + '<span class="rpt-mtg-fbar">' + bar + '<span class="rpt-mtg-note">' + _txt(dim ? (r.throughText || '') : [r.changeText, r.spanText, r.usual && r.usual.medianText ? 'usual ' + r.usual.medianText : null].filter(Boolean).join(' · ')) + '</span></span>'
      + (dim ? _chip(r.statusText || 'No comparison yet') : _chip(r.verdictText || (r.usual && r.usual.ok === false ? 'not enough weeks' : ''), verdictCls))
      + '</li>';
  }).join('');
  return (s.weekText ? '<p class="rpt-mtg-sub">' + _txt(s.weekText) + '</p>' : '') + '<ul class="rpt-mtg-rows rpt-mtg-rows--fol">' + lis + '</ul>'
    + '<p class="rpt-mtg-key"><span class="rpt-mtg-tick"></span> usual weekly change</p>';
}

function renderMeetingSlide(s, { artistName = '', standalone = false } = {}) {
  const title = _first(s, ['headline', 'title']) || s.kind;
  const group = MEETING_GROUP[s.kind] || '';
  let body;
  switch (s.kind) {
    case 'streaming-platforms': body = _streamBody(s); break;
    case 'release': body = _releaseBody(s); break;
    case 'top-songs': body = _songsBody(s); break;
    case 'trend': body = _trendBody(s); break;
    case 'geography': body = _geoBody(s); break;
    case 'best-post': body = _bestBody(s); break;
    case 'posts-recent': body = _postsRecentBody(s, standalone); break;
    case 'post-history': body = _postHistoryBody(s, standalone); break;
    case 'post-comments': body = _commentsBody(s, standalone); break;
    case 'followers-board': body = _followersBody(s); break;
    case 'stream-total': body = _streamBody(s); break;
    case 'stream-cumulative': body = _cumulativeBody(s); break;
    case 'stream-weekly-spike': body = _weeklyBody(s); break;
    case 'stream-songs': body = _songsBaselineBody(s); break;
    default: body = _genericBody(s);
  }
  const who = s.artistName || artistName;
  return '<p class="rpt-eyebrow">' + _txt(group) + (who ? ' · ' + _txt(who) : '') + '</p>'
    + '<h3 class="rpt-headline">' + _txt(title) + '</h3>'
    + '<hr class="rpt-rule" />'
    + body;
}

export function renderMeetingPages(doc, { preset = '', standalone = false } = {}) {
  if (!_isWeekly(doc, preset)) return [];
  const fallbackName = doc && doc.cover && doc.cover.artistName ? doc.cover.artistName : '';
  const out = [];
  for (const deck of _decks(doc)) {
    const name = deck.artistName || (_decks(doc).length === 1 ? fallbackName : '');
    for (const s of _deckSlides(deck)) out.push(renderMeetingSlide(s, { artistName: name, standalone }));
  }
  return out;
}

const MTG_CSS = [
  '.rpt-mtg-logo{display:inline-flex;vertical-align:middle;flex:none}',
  '.rpt-mtg-logo--dim{opacity:.35;filter:grayscale(1)}',
  '.rpt-mtg-hero{display:flex;justify-content:space-between;align-items:flex-end;gap:8mm;margin:0 0 3mm}',
  '.rpt-mtg-hero-num{font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;font-size:26pt;font-weight:600;margin:0;line-height:1.05;font-variant-numeric:tabular-nums;color:#111827}',
  '.rpt-mtg-hero-num--sm{font-size:20pt;color:#4b5563}',
  '.rpt-mtg-hero-unit{font-size:10pt;color:#4b5563;margin:1mm 0 0}',
  '.rpt-mtg-life{text-align:right}',
  '.rpt-mtg-sub{font-size:10pt;color:#4b5563;margin:0 0 4mm}',
  '.rpt-mtg-stack{display:block;width:100%;height:5mm;border-radius:1.5mm;margin:0 0 4mm;background:#eceef1}',
  '.rpt-mtg-cov{display:flex;align-items:center;gap:1.6mm;margin:0 0 4mm}',
  '.rpt-mtg-dot{width:3mm;height:3mm;border-radius:50%;border:1.2pt solid transparent;display:inline-block}',
  '.rpt-mtg-dot--off{background:transparent}',
  '.rpt-mtg-rows{list-style:none;margin:0;padding:0}',
  '.rpt-mtg-row,.rpt-mtg-frow{display:flex;align-items:center;gap:3mm;padding:.8mm 0;border-bottom:.25pt solid #e3e5e9;font-size:10pt}',
  '.rpt-mtg-row--dim{opacity:.62}',
  '.rpt-mtg-sw{width:1.6mm;height:6mm;border-radius:1mm;flex:none}',
  '.rpt-mtg-label{flex:1;min-width:0;color:#16181d}',
  '.rpt-mtg-val{font-variant-numeric:tabular-nums;font-weight:600;white-space:nowrap}',
  '.rpt-mtg-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5pt}',
  '.rpt-mtg-note{font-size:9pt;color:#6b7280}',
  '.rpt-mtg-chip{border:.5pt solid #c9ccd2;border-radius:3mm;padding:.4mm 2.2mm;font-size:9pt;color:#4b5563;white-space:nowrap}',
  '.rpt-mtg-chip--up{border-color:#1b8a4b;color:#1b8a4b}.rpt-mtg-chip--down{border-color:#b4472b;color:#b4472b}',
  '.rpt-mtg-chips{display:flex;gap:2mm;flex-wrap:wrap;margin:3mm 0}',
  '.rpt-mtg-info{font-size:9pt;color:#6b7280;margin:3mm 0 0}.rpt-mtg-i{color:#2f6df6}',
  '.rpt-mtg-hbar{flex:0 0 40mm;height:2.2mm;background:#eceef1;border-radius:1mm;overflow:hidden;display:inline-block}',
  '.rpt-mtg-hbar>span{display:block;height:100%}',
  '.rpt-mtg-song{display:flex;gap:3mm;align-items:flex-start;padding:2.2mm 0;border-bottom:.25pt solid #e3e5e9;font-size:10.5pt}',
  '.rpt-mtg-rank{width:5mm;color:#6b7280;font-variant-numeric:tabular-nums}',
  '.rpt-mtg-song-main{flex:1;display:flex;flex-direction:column;gap:1mm;min-width:0}',
  '.rpt-mtg-song-bar{display:block}.rpt-mtg-song-bar .rpt-mtg-stack{height:2.4mm;margin:0}',
  '.rpt-mtg-logos{display:flex;gap:1.5mm}',
  '.rpt-mtg-line{display:block;width:100%;height:30mm}',
  '.rpt-mtg-chart{margin:2mm 0 4mm}',
  '.rpt-mtg-axis{display:flex;justify-content:space-between;font-size:9pt;color:#6b7280;margin:1mm 0 0}',
  '.rpt-mtg-thumb{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.5mm;width:30mm;height:30mm;border-radius:2.5mm;overflow:hidden;flex:none;border:.5pt solid transparent;background:#eceef1}',
  '.rpt-mtg-thumb--lg{width:36mm;height:36mm}',
  '.rpt-mtg-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}',
  '.rpt-mtg-badge{position:absolute;top:1.5mm;left:1.5mm;background:#fff;border-radius:50%;padding:.6mm;display:inline-flex}',
  '.rpt-mtg-type{position:absolute;bottom:1.5mm;right:1.5mm;background:#16181dcc;color:#fff;font-size:9pt;padding:0 1.6mm;border-radius:2mm}',
  '.rpt-mtg-lead{font-size:9pt;color:#374151;text-align:center;padding:0 2mm;line-height:1.25}',
  '.rpt-mtg-posts{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5mm 6mm}',
  '.rpt-mtg-post{display:flex;gap:3mm;break-inside:avoid}',
  '.rpt-mtg-post-main{min-width:0;flex:1}',
  '.rpt-mtg-post-cap{font-size:10pt;margin:0 0 1mm;color:#16181d}',
  '.rpt-mtg-figs{list-style:none;margin:1.5mm 0 0;padding:0;display:flex;flex-direction:column;gap:.8mm}',
  '.rpt-mtg-fig{display:flex;align-items:baseline;gap:1.6mm;font-size:10pt}',
  '.rpt-mtg-fig--none{color:#6b7280}',
  '.rpt-mtg-ico{align-self:center;color:#6b7280}',
  '.rpt-mtg-fig-v{font-weight:600;font-variant-numeric:tabular-nums}.rpt-mtg-fig-k{font-size:9pt;color:#6b7280}',
  '.rpt-mtg-delta{font-size:9pt;font-variant-numeric:tabular-nums}.rpt-mtg-delta--up{color:#1b8a4b}.rpt-mtg-delta--down{color:#b4472b}',
  // Owner 2026-10-12 ("maximize space"): post-movement cards, comments and
  // follower rows are set compact here, so the preview and the PDF match.
  '.rpt-mtg-hist{display:flex;flex-direction:column;gap:3mm}',
  '.rpt-mtg-hist-post{break-inside:avoid;border-top:.25pt solid #e3e5e9;padding-top:3mm}',
  '.rpt-mtg-hist-head{display:flex;gap:3mm;align-items:center;margin:0 0 1mm}',
  '.rpt-mtg-hist-head .rpt-mtg-thumb{width:11mm;height:11mm}',
  '.rpt-mtg-multis{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:3mm 6mm}',
  '.rpt-mtg-multi{min-width:0}.rpt-mtg-multi .rpt-mtg-line{height:13mm}',
  '.rpt-mtg-multi-k{font-size:9pt;color:#6b7280;margin:0;display:flex;gap:1.5mm;align-items:center}',
  '.rpt-mtg-multi-v{font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;font-size:14pt;font-weight:600;margin:0;font-variant-numeric:tabular-nums}',
  '.rpt-mtg-comments{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:3mm}',
  '.rpt-mtg-comment{display:flex;gap:4mm;align-items:flex-start;break-inside:avoid}',
  '.rpt-mtg-comment .rpt-mtg-thumb{width:20mm;height:20mm}',
  '.rpt-mtg-quote{font-size:11pt;margin:0 0 1.5mm;font-style:italic;color:#16181d}',
  '.rpt-mtg-fname{display:flex;flex-direction:column;flex:1;min-width:0}',
  '.rpt-mtg-fbar{display:flex;flex-direction:column;gap:.6mm;flex:0 0 52mm}',
  '.rpt-mtg-div{display:block;width:100%;height:3.2mm}',
  '.rpt-mtg-key{font-size:9pt;color:#6b7280;margin:4mm 0 0;display:flex;align-items:center;gap:2mm}',
  '.rpt-mtg-tick{display:inline-block;width:.5mm;height:3mm;background:#16181d}',
];

/**
 * renderReportDocument(doc, { editable }) → the paginated document.
 *
 * ONE renderer for the preview and the export. `editable` is the only
 * difference between them, and it adds affordances only — never a figure, never
 * a caption, never a page.
 *
 * A PAGINATION FAULT IS PRINTED, NOT SWALLOWED. §2.5b's law is checked at run
 * time (`paginationFaults`) and any breach is stated at the head of the
 * document. A layout law nothing checks while running is a layout suggestion,
 * and a document that quietly violated it would be exactly the ragged artifact
 * the law exists to forbid.
 */
export function renderReportDocument(doc, { editable = false, orgName = '', preset = '', standalone = false, inlineCss = true, sheets = null } = {}) {
  if (!doc || doc.ok !== true) return '';
  const pages = paginate(doc);
  const faults = paginationFaults(pages);
  const faultNote = faults.length
    ? '<div class="rpt-fault" role="status"><p class="rpt-eyebrow">Layout</p>'
      + '<ul class="rpt-refusal-list">'
      + faults.map((f) => '<li class="rpt-refusal-row">' + escapeHtml(f) + '</li>').join('')
      + '</ul></div>'
    : '';

  const meeting = renderMeetingPages(doc, { preset, standalone });
  const m = meeting.length;
  const total = pages.length + m;
  // Measured sheets (sheet-pack.js) group these pages onto paper; a plan that
  // does not cover exactly these pages, in order, is ignored, never guessed at.
  const plan = validSheetPlan(sheets, total);
  const list = [];
  pages.forEach((p) => {
    if (p.kind === 'cover') {
      // The meeting run follows the cover; later pages shift by its length.
      // The exported file flows across however many sheets it needs (its own
      // footer numbers them), so only the preview's sheets state a count.
      list.push(page('cover', p.index, renderCover(doc.cover, doc.sections, { orgName, preset, pageCount: standalone ? 0 : (plan ? plan.sheets.length : total), screen: editable }), { editable }));
      meeting.forEach((inner, i) => list.push(page('meeting', p.index + 1 + i, inner, { editable })));
      return;
    }
    if (p.kind === 'glance') { list.push(page('glance', p.index + m, renderAtAGlance(doc.atAGlance), { editable })); return; }
    const inner = p.slots.map((section) => {
      // A seam sits after EVERY section when the document is editable, so the
      // reader can add at any point in the arc, including the very end. The
      // mandatory colophon is the one exception: nothing prints after it, so a
      // seam below it would offer an insertion point the arc does not have.
      // A section split across sheets (S9 follow-up) offers the seam only
      // after its LAST placement — a seam mid-section would insert a new
      // section between two sheets of the SAME one.
      const isLast = !section.continued || section.continued.last;
      const wants = editable && !section.mandatory && isLast;
      return renderSection(section, { editable })
        + (wants ? seam(section.sectionId) : '');
    }).join('');
    list.push(page('sections', p.index + m, inner, { editable }));
  });
  // A page taller than a sheet is marked so its blocks may run on (print).
  for (const i of plan ? plan.tall : []) list[i] = list[i].replace('<section class="rpt-page ', '<section class="rpt-page rpt-page--tall ');
  const n = plan ? plan.sheets.length : 0;
  const body = plan
    ? plan.sheets.map((group, k) => '<div class="rpt-sheet" data-sheet="' + (k + 1) + '">'
      + group.map((i) => list[i]).join('')
      + (standalone ? '' : '<p class="rpt-sheet-folio" aria-hidden="true">' + (k + 1) + ' / ' + n + '</p>')
      + '</div>').join('')
    : list.join('');

  // The meeting pages dress themselves: the preview has no stylesheet partial
  // for them, and the export carries MTG_CSS in its own <style>.
  const mtgStyle = m && inlineCss ? '<style class="rpt-mtg-css">' + MTG_CSS.join('') + '</style>' : '';
  return faultNote + mtgStyle
    + '<div class="rpt-doc" data-pages="' + escapeHtml(String(total)) + '"'
    + (plan ? ' data-sheets="' + plan.sheets.length + '"' : '') + '>' + body + '</div>';
}

/** A sheet plan ({ sheets, tall }) is usable only when its sheets list every
 *  page exactly once, in document order, in non-empty groups, and `tall` names
 *  only real pages. Anything else → null (the pages flow instead). */
export function validSheetPlan(plan, total) {
  const sheets = plan && plan.sheets;
  if (!Array.isArray(sheets) || !sheets.length || !(total > 0)) return null;
  let next = 0;
  for (const g of sheets) {
    if (!Array.isArray(g) || !g.length) return null;
    for (const i of g) { if (i !== next) return null; next += 1; }
  }
  if (next !== total) return null;
  const tall = Array.isArray(plan.tall) ? plan.tall.filter((i) => Number.isInteger(i) && i >= 0 && i < total) : [];
  return { sheets, tall };
}

/**
 * buildExportHtml(doc, title) → a SELF-CONTAINED HTML document for `export:save`.
 *
 * The same `renderReportDocument` markup, wrapped in a minimal document whose
 * styles are INLINED — the export leaves the app, so it cannot reference the
 * app's stylesheet, and the print palette is re-derived here for paper (ink on
 * white, one accent, greys) rather than a dark-theme screenshot being inverted.
 *
 * `editable: false` is passed explicitly, not defaulted: an artifact must never
 * carry the interface that made it.
 */
export function buildExportHtml(doc, title, { orgName = '', preset = '' } = {}) {
  const inner = renderReportDocument(doc, { editable: false, orgName, preset, standalone: true, inlineCss: false });
  const safeTitle = escapeHtml(String(title || 'Report'));
  return '<!doctype html><html lang="en"><head><meta charset="utf-8" />'
    + '<title>' + safeTitle + '</title>'
    + '<style>' + EXPORT_CSS + MTG_CSS.join('') + '</style>'
    + '</head><body class="rpt-export">' + inner + '</body></html>';
}

// ═══════════════════════════════════════════════════════════════════════════
// EXCEL PARITY (report R3, item 6): the Excel export used to bypass this
// document entirely — `x-rpt-export-excel` called the dormant raw-data
// workbook engine (screens/data/export/adapter.js's `loadExportVM` +
// `buildExportPayload`), which reads the WHOLE artist regardless of which
// sections were picked, what window was chosen, or what params a section
// carried. PDF and Excel could print two different reports from the same
// composer state. `buildExportSheets(doc, artistName)` fixes that by reading
// the SAME composed `ReportDocument` `buildExportHtml` reads — the sections
// picked, the window applied, and the params respected are already baked
// into `doc` by the time either export function sees it, so there is no
// second place for the two to disagree.
//
// RAW VALUES, NOT HTML. A spreadsheet cell is a value, not markup — these
// helpers deliberately do NOT reuse blocks.js's `dash`/`num`/`pct` (those
// return escaped HTML strings meant for a `.rpt-td`). A missing figure is an
// empty cell here, the spreadsheet's own way of saying "no value", mirroring
// the null-vs-zero rule blocks.js keeps for print: a genuine 0 stays 0, a
// null/undefined becomes '' rather than a fabricated 0 or a literal "null".
//
// TABULAR BLOCKS ONLY. A block kind that is fundamentally a CHART (a
// `multi-line-chart` series, the drawn half of `post-trajectories` /
// `release-source-mix` / `composed-comparison`) has no honest spreadsheet
// row — printing "the chart is not exported" would be a claim; instead the
// tabular half of those kinds is what makes the sheet (`release-source-mix`'s
// `topSources`, `composed-comparison`'s per-panel coverage), and a kind with
// nothing tabular at all (`answer`, `note`) contributes no rows, honestly.

/** _cell(v) → a spreadsheet-safe scalar. null/undefined → '' (never "null" or a fabricated 0). */
function _cell(v) {
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.map((x) => (x == null ? '' : String(x))).join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** A field name humanized for a column header. Mirrors blocks.js's `_humanKey`. */
function _sheetHumanKey(key) {
  const s = String(key || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '—';
}

const _SHEET_MAX_COLUMNS = 12;

/**
 * _rowsToSheetLines(rows) → [[header...], [row...], ...] | null.
 *
 * `rows` is an array of flat objects — the union of every row's own keys
 * becomes the header, in first-seen order, capped at `_SHEET_MAX_COLUMNS` so
 * one oddly-shaped row cannot blow a sheet out to an unreadable width. null
 * for an empty or non-array input, so the caller can skip the block entirely
 * rather than emit a header with no data beneath it.
 */
function _rowsToSheetLines(rows) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && typeof r === 'object' && !Array.isArray(r));
  if (!list.length) return null;
  const keys = [];
  for (const r of list) {
    for (const k of Object.keys(r)) {
      if (keys.length >= _SHEET_MAX_COLUMNS) break;
      if (!keys.includes(k)) keys.push(k);
    }
  }
  const header = keys.map(_sheetHumanKey);
  const dataRows = list.map((r) => keys.map((k) => _cell(r[k])));
  return [header, ...dataRows];
}

/**
 * _blockRows(kind, data) → an array of flat row objects for a block's data, or
 * null when the kind is chart-only / narrative-only and has nothing tabular
 * to export. Each case reads the EXACT data contract blocks.js's own
 * renderer for that `kind` documents (verified against blocks.js, not
 * guessed) so the workbook and the PDF table can never silently diverge on
 * what a field means.
 */
function _blockRows(kind, data) {
  const d = data && typeof data === 'object' ? data : {};
  switch (kind) {
    case 'mover-list':
    case 'surge-list':
    case 'signal-list':
    case 'timeline':
    case 'post-table':
    case 'ranked-bars':
    case 'table':
    case 'pitch-platform-funnel':
    case 'pitch-aging':
    case 'pitch-by-song':
      return Array.isArray(data) ? data : [];
    case 'release-detail':
      return (Array.isArray(d.table) ? d.table : []).map((r) => ({
        service: r && r.platformKey, streams: r && r.total, gained: r && r.week, source: r && r.source,
      }));
    case 'coverage-grid': {
      const rows = [];
      for (const a of (Array.isArray(data) ? data : [])) {
        for (const p of (Array.isArray(a && a.platforms) ? a.platforms : [])) rows.push(p);
      }
      return rows;
    }
    case 'lineage-table':
      return Array.isArray(d.platforms) ? d.platforms : [];
    case 'colophon-sources':
      return Array.isArray(d.sources) ? d.sources : [];
    case 'geo-map':
      return [
        ...(Array.isArray(d.countries) ? d.countries.map((c) => ({ ...c, kind: 'Country' })) : []),
        ...(Array.isArray(d.cities) ? d.cities.map((c) => ({ ...c, kind: 'City' })) : []),
      ];
    case 'demographics':
      return Array.isArray(d.buckets) ? d.buckets : (Array.isArray(d.age) ? d.age : []);
    case 'audience-orientation': {
      const disc = d.discovery || {};
      const cap = d.capability || {};
      return [{ combinedReach: disc.total != null ? disc.total : null, connectionsPooled: Array.isArray(cap.platforms) ? cap.platforms.length : 0 }];
    }
    case 'aggregate-strip':
    case 'funnel':
    case 'spend':
      return [d];
    case 'comment-list':
      return (Array.isArray(d.topComments) ? d.topComments : []).map((c) => ({
        author: c && c.author, text: c && c.text, likes: c && c.likes, replies: c && c.replies,
      }));
    case 'repeat-commenters':
      return (Array.isArray(d.repeatCommenters) ? d.repeatCommenters : []).map((c) => ({
        commenter: c && c.author, comments: c && c.count, services: c && c.platforms, lastSeen: c && c.lastSeen,
      }));
    case 'geo-movement': {
      const rows = [];
      for (const s of (Array.isArray(d.scopes) ? d.scopes : [])) {
        for (const p of (Array.isArray(s && s.platforms) ? s.platforms : [])) {
          if (!p || p.available !== true) continue;
          for (const m of (Array.isArray(p.movers) ? p.movers : [])) {
            rows.push({ kind: s.label, service: p.label, place: m.name, now: m.value, before: m.prior, change: m.delta });
          }
        }
      }
      return rows;
    }
    case 'comment-depth': {
      const rows = [];
      for (const p of (Array.isArray(d.platforms) ? d.platforms : [])) {
        for (const w of (Array.isArray(p && p.weeks) ? p.weeks : [])) {
          rows.push({ service: (p && (p.label || p.platform)), week: w && w.weekStart, comments: w && w.comments, likedShare: w && w.likedShare, repliedShare: w && w.repliedShare });
        }
      }
      return rows;
    }
    case 'pitch-lifecycle':
      return Array.isArray(d.weeks) ? d.weeks : [];
    case 'source-mix-shift': {
      const rows = [];
      for (const p of (Array.isArray(d.platforms) ? d.platforms : [])) {
        for (const c of (Array.isArray(p && p.change) ? p.change : [])) {
          rows.push({ service: p && p.label, source: c && c.source, sharePct: c && c.pct, changePts: c && c.deltaPts });
        }
      }
      return rows;
    }
    case 'post-trajectories':
      return (Array.isArray(d.posts) ? d.posts : []).map((p) => ({
        cohort: p && p.cohortLabel, post: p && p.caption, platform: p && p.platformLabel,
        captures: p && p.pointCount, latestDay: p && p.latestDayOffset, latestValue: p && p.latestValue,
      }));
    case 'release-source-mix':
      return Array.isArray(d.topSources) ? d.topSources : [];
    case 'share-led-content':
      return Array.isArray(d.posts) ? d.posts : [];
    case 'composed-comparison':
      return (Array.isArray(d.panels) ? d.panels : []).map((p) => ({
        subject: p && p.title, status: p && p.status,
        coverage: (p && p.status === 'series') ? p.coverage : ((p && p.reason) || ''),
      }));
    case 'catalog-platform-splits': {
      const rows = [];
      for (const r of (Array.isArray(d.releases) ? d.releases : [])) {
        for (const pt of (Array.isArray(r && r.platformTotals) ? r.platformTotals : [])) {
          rows.push({ release: r && r.title, service: pt && pt.platformKey, streams: pt && pt.total, captured: pt && pt.capturedAt, source: pt && pt.provenance });
        }
      }
      return rows;
    }
    case 'colophon-methods': {
      const rows = [];
      for (const m of (Array.isArray(d.methods) ? d.methods : [])) rows.push({ note: m });
      for (const l of (Array.isArray(d.limits) ? d.limits : [])) rows.push({ note: [(l && l.what) || '', (l && l.why) || ''].filter(Boolean).join(': ') });
      return rows;
    }
    // Chart-only or narrative-only kinds: `multi-line-chart`, `geo-table`
    // (superseded on-page by `geo-map`; no live serializer emits it),
    // `answer` (a re-run question, never a stored figure — E-8), `note`.
    default:
      return null;
  }
}

/**
 * buildExportSheets(doc, artistName) → `[{ name, rows }]`, the SAME shape
 * `window.api.export.save` already accepts for `format:'excel'` (matching
 * the sheet shape `_buildReportSheetsArray` in screens/data/export/adapter.js
 * has always sent through that channel) — no IPC change, no
 * `electron/sheets-writer.js` change, no `electron/ipc-handlers.js` change.
 *
 * One sheet named "Report" (the cover facts: artist, period, persona, which
 * sections printed, when it was generated), then one sheet per PRINTABLE
 * section (`status === 'ok'`) in the SAME canonical arc order the document
 * prints in. An empty/unavailable section contributes no sheet — there is
 * nothing tabular in a reason sentence, and the PDF already states it in the
 * section's place.
 */
export function buildExportSheets(doc, artistName) {
  if (!doc || doc.ok !== true) return [];
  const cover = doc.cover || {};
  const sections = Array.isArray(doc.sections) ? doc.sections : [];
  const printable = sections.filter((s) => s && s.status === 'ok');

  const sheets = [{
    name: 'Report',
    rows: [
      ['Artist', artistName || cover.artistName || ''],
      ['Period', cover.periodLabel || ''],
      ['Persona', cover.personaName || 'All personas'],
      ['Sections', printable.map((s) => s.label).join(', ')],
      ['Generated', doc.generatedAt || ''],
    ],
  }];

  const usedNames = new Set(['Report']);
  const sheetName = (label) => {
    const base = String(label || 'Section').replace(/[\\/*?:[\]]/g, ' ').trim().slice(0, 31) || 'Section';
    let name = base;
    let n = 2;
    while (usedNames.has(name)) { name = (base.slice(0, 28) + ' ' + n).slice(0, 31); n += 1; }
    usedNames.add(name);
    return name;
  };

  for (const section of printable) {
    const rows = [];
    rows.push(['Headline', (section.headline && section.headline.sentence) || '']);
    if (section.honesty && section.honesty.scope) rows.push(['Scope', section.honesty.scope]);
    let any = false;
    for (const b of (Array.isArray(section.blocks) ? section.blocks : [])) {
      const flat = _blockRows(b && b.kind, b && b.data);
      const lines = flat ? _rowsToSheetLines(flat) : null;
      if (!lines) continue;
      any = true;
      rows.push([]);
      rows.push([b.title || b.kind]);
      for (const line of lines) rows.push(line);
    }
    if (!any) {
      rows.push([]);
      rows.push(['Note', 'This section is chart or narrative only in this build; open the PDF for its full detail.']);
    }
    sheets.push({ name: sheetName(section.label || section.sectionId), rows });
  }

  return sheets;
}

/**
 * The print stylesheet, inlined into every exported artifact.
 *
 * It is a DELIBERATE second copy of the page vocabulary, not a duplication
 * mistake: styles/22-explore-rpt.css dresses the preview inside the themed app
 * (and must be theme-aware, tokenized and gate-compliant), while this one
 * dresses a file that will be opened outside the app with no tokens, no theme
 * and no cascade to inherit. The CLASS NAMES are identical, so the two can only
 * diverge in colour and page furniture — the structure is the one renderer's.
 */
const EXPORT_CSS = [
  '*{box-sizing:border-box}',
  'body{margin:0;background:#fff;color:#16181d;',
  "font-family:ui-serif,Georgia,'Times New Roman',serif;font-size:11pt;line-height:1.5}",
  ".rpt-eyebrow,.rpt-folio,.rpt-scope,.rpt-block-prov,.rpt-chart-scale,.rpt-cover-clock,.rpt-cover-org,.rpt-marks,.rpt-bridge{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}",
  '.rpt-page{page-break-after:always;break-after:page;padding:18mm 16mm;min-height:247mm;position:relative}',
  '.rpt-page:last-child{page-break-after:auto;break-after:auto}',
  '.rpt-eyebrow{font-size:8pt;letter-spacing:normal;color:#6b7280;margin:0 0 6pt}',
  '.rpt-headline{font-size:16pt;font-weight:600;margin:0 0 4pt;line-height:1.25}',
  '.rpt-headline-figure{font-size:13pt;margin:0 0 4pt;color:#374151}',
  '.rpt-rule{border:0;border-top:.5pt solid #c9ccd2;margin:8pt 0 12pt}',
  '.rpt-scope{font-size:8pt;color:#6b7280;margin:0 0 10pt}',
  '.rpt-continued{font-size:8pt;letter-spacing:normal;color:#6b7280;font-style:italic;margin:0 0 4pt}',
  '.rpt-block{margin:0 0 14pt;break-inside:avoid;page-break-inside:avoid}',
  '.rpt-block-title{font-size:11pt;font-weight:600;margin:0 0 5pt}',
  '.rpt-block-caption{font-size:9pt;color:#4b5563;margin:5pt 0 0}',
  '.rpt-block-prov{font-size:8pt;color:#6b7280;margin:3pt 0 0}',
  '.rpt-table{width:100%;border-collapse:collapse;font-size:9pt}',
  '.rpt-th{text-align:left;border-bottom:.75pt solid #16181d;padding:4pt 6pt;font-size:8.5pt;',
  'font-weight:500;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}',
  '.rpt-td{border-bottom:.25pt solid #e3e5e9;padding:4pt 6pt}',
  '.rpt-end{text-align:right}',
  '.rpt-dash{color:#9aa0a8}',
  '.rpt-note,.rpt-reason{font-size:9pt;color:#4b5563;margin:6pt 0 0}',
  '.rpt-bars{list-style:none;margin:0;padding:0}',
  '.rpt-bar{display:grid;grid-template-columns:38% 1fr 14%;gap:6pt;align-items:center;',
  'font-size:9pt;padding:2pt 0}',
  '.rpt-bar-track{background:#eceef2;height:7pt;position:relative}',
  '.rpt-bar-fill{display:block;height:100%;background:#2f6df6}',
  '.rpt-bar-value{text-align:right}',
  '.rpt-chart{margin:0 0 10pt}',
  '.rpt-chart-svg{width:100%;height:34mm}',
  '.rpt-line{fill:none;stroke-width:1.4;vector-effect:non-scaling-stroke}',
  '.rpt-dot{stroke:none}',
  '.rpt-s0{stroke:#2f6df6;fill:#2f6df6}.rpt-s1{stroke:#4b5563;fill:#4b5563}',
  '.rpt-s2{stroke:#6b7280;fill:#6b7280}.rpt-s3{stroke:#9aa0a8;fill:#9aa0a8}',
  '.rpt-s4{stroke:#b6bac1;fill:#b6bac1}.rpt-s5{stroke:#c9ccd2;fill:#c9ccd2}',
  '.rpt-swatch{display:inline-block;width:8pt;height:3pt;margin-right:4pt}',
  '.rpt-chart-label{font-size:9pt;margin:0 0 3pt}',
  '.rpt-chart-scale,.rpt-chart-gap{font-size:8pt;color:#6b7280;margin:3pt 0 0}',
  '.rpt-pairs{display:grid;grid-template-columns:repeat(2,1fr);gap:6pt 14pt;margin:0}',
  '.rpt-pair-k{font-size:8pt;color:#6b7280;letter-spacing:normal}',
  '.rpt-pair-v{font-size:12pt;margin:0}',
  '.rpt-marks{list-style:none;margin:10pt 0 0;padding:8pt 0 0;border-top:.25pt solid #e3e5e9;font-size:8pt;color:#4b5563}',
  '.rpt-mark-k{font-weight:600}',
  '.rpt-bridge{font-size:9pt;color:#4b5563;margin:0 0 10pt;font-style:italic}',
  '.rpt-cover{padding-top:0}',
  '.rpt-cover-top{display:flex;justify-content:space-between;gap:8mm;margin:0 0 34mm}',
  '.rpt-cover-org{font-size:9pt;color:#374151;margin:0;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;font-weight:600}',
  '.rpt-cover-kind{font-size:9pt;color:#6b7280;margin:0;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}',
  '.rpt-cover-artist{font-size:40pt;font-weight:600;margin:0 0 6pt;line-height:1.05}',
  '.rpt-cover-brief{font-size:12pt;line-height:1.45;color:#16181d;margin:10mm 0 0;max-width:150mm}',
  '.rpt-cover-prov{margin:12mm 0 0}',
  '.rpt-cover-prov-title{font-size:10pt;font-weight:600;margin:0 0 3pt;font-family:-apple-system,"Helvetica Neue",Arial,sans-serif}',
  '.rpt-cover-prov-table th[scope=row]{font-weight:500;text-align:left}',
  '.rpt-cover-period{font-size:13pt;color:#374151;margin:0 0 4pt}',
  '.rpt-cover-scope,.rpt-cover-name{font-size:11pt;color:#4b5563;margin:0 0 4pt}',
  '.rpt-cover-clock{font-size:8pt;color:#6b7280;margin:10mm 0 0}',
  '.rpt-cover-figs{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6mm 10mm;margin:10mm 0 0;padding:5mm 0 0;border-top:1px solid #d1d5db}',
  '.rpt-cover-fig{margin:0}',
  '.rpt-cover-fig-label{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:7.5pt;letter-spacing:.06em;color:#6b7280;margin:0 0 2pt}',
  '.rpt-cover-fig-num{font-family:-apple-system,"Helvetica Neue",Arial,sans-serif;font-variant-numeric:tabular-nums;font-size:22pt;font-weight:600;margin:0 0 3pt;color:#111827}',
  '.rpt-cover-fig-line{font-size:9pt;color:#4b5563;margin:0;line-height:1.35}',
  '.rpt-cover-fig-unit{color:#111827;font-weight:500;margin:0 0 3pt}',
  '.rpt-cover-fig-src{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:7.5pt;color:#6b7280;margin:3pt 0 0}',
  '.rpt-cover-note{font-style:italic;font-size:9.5pt;color:#4b5563;margin:8mm 0 0}',
  '.rpt-glance-list{list-style:none;margin:0;padding:0}',
  '.rpt-glance-row{display:grid;grid-template-columns:26% 1fr auto;gap:8pt;',
  'padding:6pt 0;border-bottom:.25pt solid #e3e5e9;font-size:10pt}',
  '.rpt-glance-label{font-size:8pt;letter-spacing:normal;color:#6b7280}',
  '.rpt-quotes{list-style:none;margin:0;padding:0}',
  '.rpt-quote{border-left:1.5pt solid #c9ccd2;padding:0 0 0 8pt;margin:0 0 8pt}',
  '.rpt-quote-text{margin:0;font-size:10pt}',
  '.rpt-quote-meta{margin:2pt 0 0;font-size:8pt;color:#6b7280}',
  '.rpt-params{list-style:none;margin:6pt 0 0;padding:0;display:flex;flex-wrap:wrap;gap:4pt}',
  '.rpt-param{border:.25pt solid #c9ccd2;padding:2pt 5pt;font-size:8pt}',
  '.rpt-param-k{color:#6b7280;margin-right:4pt}',
  '.rpt-colo-list{margin:0 0 8pt;padding-left:12pt;font-size:9pt;color:#4b5563}',
  '.rpt-colo-k{font-weight:600;color:#16181d}',
  '.rpt-scopes{margin:8pt 0 0;padding-left:12pt;font-size:8pt;color:#6b7280}',
  '.rpt-folio{position:absolute;bottom:10mm;right:16mm;font-size:8pt;color:#9aa0a8;margin:0}',
  '.rpt-answer-q{font-size:11pt;margin:0 0 4pt}',
  '.rpt-answer-line{font-size:12pt;margin:0 0 4pt}',
  '.rpt-answer-figure{font-size:16pt;margin:0}',
  '.rpt-tablewrap{overflow:visible}',
  // Owner 2026-10-12: "don't use so much white space, clean and consolidated".
  // The file flows instead of printing one sheet per page: a short slide or
  // section no longer leaves the rest of its page empty (41 sheets → ~14).
  // The printer's own 0.5in margin is the only margin; pages are separated by
  // a hairline; posts, comments, rows and charts never split across a sheet; a
  // heading never sits alone at a page foot. The app preview keeps its sheets.
  '.rpt-page{break-after:auto;page-break-after:auto;min-height:0;padding:0;margin:0}',
  '.rpt-page+.rpt-page{border-top:.5pt solid #d6d9de;margin-top:5mm;padding-top:4.5mm}',
  '.rpt-page--cover+.rpt-page{border-top:0;margin-top:5mm}',
  '.rpt-eyebrow,.rpt-headline,.rpt-headline-figure,.rpt-scope,.rpt-block-title,.rpt-rule{break-after:avoid;page-break-after:avoid}',
  '.rpt-folio,.rpt-cont-head{display:none}',
  '.rpt-rule{margin:5pt 0 8pt}',
  '.rpt-block{margin:0 0 9pt}',
  '.rpt-cover-top{margin:0 0 8mm}',
  '.rpt-cover-artist{font-size:30pt}',
  '.rpt-cover-brief{margin:4mm 0 0;font-size:11pt}',
  '.rpt-cover-figs{margin:6mm 0 0;padding:4mm 0 0;gap:4mm 10mm}',
  '.rpt-cover-prov{margin:6mm 0 0}',
  '.rpt-cover-clock{margin:4mm 0 0}',
  '.rpt-cover-note{margin:4mm 0 0}',
  // Owner 2026-10-12, "some pages are still just one thing": a whole slide or
  // block kept together jumped to the next sheet and left half a page blank.
  // Now long blocks (tables, lists) flow across sheets; a meeting slide stays
  // one object (its figure never on one page and its rows on the next); the
  // small units — a table row, a list item, one chart, one post, one comment —
  // stay whole, and a heading still never sits alone at a page foot.
  '.rpt-block{break-inside:auto;page-break-inside:auto}',
  '.rpt-page--meeting{break-inside:avoid;page-break-inside:avoid}',
  'tr,li,svg,.rpt-chart{break-inside:avoid;page-break-inside:avoid}',
  '.rpt-headline,.rpt-headline-figure,.rpt-block-title{break-inside:avoid;page-break-inside:avoid}',
  // The colophon's long method notes read in two columns at print size.
  '.rpt-colo-list{column-count:2;column-gap:8mm;font-size:8.5pt;line-height:1.35}',
  // A block's one-line caption stays with the block, never alone on a sheet.
  '.rpt-block-caption{break-before:avoid;page-break-before:avoid}',
  // Small multiples three across, short, instead of six full-width charts.
  '.rpt-charts--grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4mm 6mm}',
  '.rpt-charts--grid .rpt-chart{margin:0;break-inside:avoid}',
  '.rpt-charts--grid .rpt-chart-svg{height:20mm}',
  // In print two or three panels sit three across too (a full-width stack of
  // three filled two thirds of a sheet).
  '.rpt-charts:has(>.rpt-chart+.rpt-chart){display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4mm 6mm}',
  '.rpt-charts:has(>.rpt-chart+.rpt-chart)>.rpt-chart{margin:0;break-inside:avoid}',
  '.rpt-charts:has(>.rpt-chart+.rpt-chart) .rpt-chart-svg{height:20mm}',
  // A trend is a line, never a filled wedge: the series colour rule above set
  // `fill` on the polyline too, and it out-ranked .rpt-line's fill:none.
  'polyline.rpt-line,path.rpt-line{fill:none}',
  // A page never lets its first or last child's margin leak outside it, so the
  // layout sheet-pack.js measures is the layout that prints.
  '.rpt-page{display:flow-root}',
  // MEASURED PAGE BREAKS (sheet-pack.js paginateExportHtml): a printed page
  // starts exactly where the measurement said; a page that starts one loses
  // its rule; a unit taller than a page runs on.
  '.rpt-break{break-before:page;page-break-before:always}',
  '.rpt-page.rpt-break{border-top:0;margin-top:0;padding-top:0}',
  '.rpt-page.rpt-tall,.rpt-block.rpt-tall{break-inside:auto;page-break-inside:auto}',
  // A list slide's cards stack as blocks in print, so a measured break can
  // fall between two of them (the slide class out-ranks MTG_CSS's flex).
  '.rpt-page--meeting .rpt-mtg-hist,.rpt-page--meeting .rpt-mtg-comments{display:block}',
  '.rpt-page--meeting .rpt-mtg-hist>*+*,.rpt-page--meeting .rpt-mtg-comments>*+*{margin-top:3mm}',
  '.rpt-page--meeting.rpt-split{break-inside:auto;page-break-inside:auto}',
  // A measured break may fall between two table rows; the header repeats.
  '.rpt-block:has(tr.rpt-break){break-inside:auto;page-break-inside:auto}',
  'thead{display:table-header-group}',
].join('');

/** The printed content box: US Letter less the printer's 0.5in margins
 *  (electron/ipc-handlers.js printToPDF), and the space between two pages on
 *  one sheet. sheet-pack.js measures against these; the preview's sheet uses
 *  the same box (its 12.7mm padding). */
export const SHEET_GEOMETRY = Object.freeze({
  widthIn: 7.5,
  heightIn: 10,
  gapMm: 9.5,        // margin-top 5mm + padding-top 4.5mm
  ruleMm: 0.5 * 25.4 / 72, // the .5pt hairline (not drawn after the cover)
});
