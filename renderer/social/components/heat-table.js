// components/heat-table.js — the heat table (DESIGN-1.6 §5.4 "Last 8
// captures", §1.5 "Heat table", §4.4, §6, §7). optimize-16 w2a1, unit
// u24-catalog, 2026-09-25.
//
// A REAL TABLE. Rows are subjects (releases), columns are real intervals
// between captures, labelled by their end date and their length. The column
// group names what every number is. Numbers are ALWAYS printed; colour is an
// extra channel, never the only one:
//   · only OFF-USUAL cells are tinted — two steps above usual, one below — and
//     a tinted cell also carries an arrow mark and a hidden word;
//   · usual cells are neutral;
//   · short and gap columns are hatched (a per-week average over an interval
//     that is not a week), never tinted.
// "Width adds content": every column past the newest `baseCount` carries
// data-old, and the stylesheet shows those only in a wide container
// (22-music-catalog.css, @container ≥ 2200px). The table fills its card: the
// interval columns share the width the title and usual columns leave, and
// never shrink below the cell minimum (the region scrolls instead).
//
// Pure HTML string. Every interpolation is escaped; `head` (a row's leading
// cell) is trusted component HTML built by the caller from escaped parts.
import { escapeHtml } from '../lib.js';
import { infoTip } from './figure-kit.js';

const e = escapeHtml;

const CLASS_WORDS = Object.freeze({
  above1: 'above its usual',
  above2: 'far above its usual',
  below: 'below its usual',
  hatched: '',
  usual: '',
  unjudged: '',
  revised: 'the count went down (a revision)',
});

const ARROW_UP = '<svg class="heat__ar" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M5 1.6 8.8 8H1.2z" fill="currentColor"/></svg>';
const ARROW_DOWN = '<svg class="heat__ar" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="M5 8.4 1.2 2h7.6z" fill="currentColor"/></svg>';

function _mark(cls) {
  if (cls === 'above1' || cls === 'above2') return ARROW_UP;
  if (cls === 'below' || cls === 'revised') return ARROW_DOWN;
  return '';
}

/**
 * renderHeatTable({ id, caption, groupLabel, subjectLabel, usualLabel,
 *   columns, rows, baseCount, legend, footnote })
 *
 * columns  [{ head, sub, kind?, short, gap, title }]    oldest → newest
 *          (`kind` — 'short' / 'gap' — prints on its own line under `sub`,
 *           read as "13 days · gap")
 * rows     [{ head, cells: [{ text, cls, title, absent, attrs }], usual: { text, title, attrs } }]
 *          (`attrs`, optional: a prebuilt numAttrs(...) string, written verbatim
 *           onto the cell's number; absent, the markup is unchanged)
 * baseCount  how many of the newest columns show at every width (8)
 * legend   trusted HTML (the caller escapes); footnote: plain text (one line); footTip: the longer caveat, behind an ⓘ
 */
export function renderHeatTable({
  id = 'heat', caption = '', groupLabel = '', subjectLabel = 'Release', usualLabel = 'A usual week',
  columns = [], rows = [], baseCount = 8, legend = '', footnote = '', footTip = '',
} = {}) {
  const n = columns.length;
  const oldBefore = Math.max(0, n - baseCount);
  const colAttrs = (i) => {
    const c = columns[i] || {};
    return (i < oldBefore ? ' data-old="1"' : '')
      + (c.short ? ' data-short="1"' : '')
      + (c.gap ? ' data-gap="1"' : '');
  };
  // w2a1i (2026-09-25): when any column carries a kind line ("short" /
  // "gap"), every column reserves that third line, so the date and the
  // "N days" lines sit on one baseline across the header (they used to rise a
  // full line on the short and gap columns).
  const anyKind = columns.some((c) => c && c.kind);
  const heads = columns.map((c, i) => '<th scope="col" class="heat__c"' + colAttrs(i)
    + (c.title ? ' title="' + e(c.title) + '"' : '') + '>'
    + '<span class="heat__c-d n">' + e(c.head) + '</span>'
    + '<span class="heat__c-s n">' + e(c.sub)
    + (c.kind ? '<span class="heat__c-k"><span class="heat__c-dot"> · </span>' + e(c.kind) + '</span>'
      : (anyKind ? '<span class="heat__c-k heat__c-k--none" aria-hidden="true">\u00a0</span>' : ''))
    + '</span></th>').join('');
  const body = rows.map((r) => {
    const cells = columns.map((c, i) => {
      const cell = (r.cells && r.cells[i]) || { text: '—', absent: true };
      const cls = cell.cls || null;
      const word = cls ? CLASS_WORDS[cls] || '' : '';
      return '<td class="heat__cell' + (cls ? ' heat__cell--' + e(cls) : '')
        + (cell.absent ? ' heat__cell--absent' : '') + '"' + colAttrs(i)
        + (cell.title ? ' title="' + e(cell.title) + '"' : '') + '>'
        + _mark(cls)
        + '<span class="heat__v n"' + (cell.attrs || '') + '>' + e(cell.text) + '</span>'
        + (word ? '<span class="pp-vh">, ' + e(word) + '</span>' : '')
        + '</td>';
    }).join('');
    const u = r.usual || { text: '—' };
    return '<tr class="heat__row"><th scope="row" class="heat__subj">' + (r.head || '') + '</th>'
      + cells
      + '<td class="heat__usual n"' + (u.title ? ' title="' + e(u.title) + '"' : '') + (u.attrs || '') + '>' + e(u.text) + '</td></tr>';
  }).join('');
  // --heat-n8 / --heat-n12: how many interval columns show at the base width
  // and in a wide container — the table's minimum width is sized from them
  // (numbers only, so the inline style carries no caller text).
  const shown = Math.min(n, baseCount);
  return '<div class="heat" id="' + e(id) + '" data-columns="' + n + '" data-base="' + shown + '"'
    + ' style="--heat-n8:' + shown + ';--heat-n12:' + n + '">'
    + '<div class="heat__scroll" role="region" aria-labelledby="' + e(id) + '-cap" tabindex="0">'
    + '<table class="heat__t">'
    + '<caption id="' + e(id) + '-cap" class="pp-vh">' + e(caption) + '</caption>'
    + '<colgroup><col class="heat__col-subj">' + columns.map((c, i) => '<col class="heat__col"' + colAttrs(i) + '>').join('')
    + '<col class="heat__col-usual"></colgroup>'
    + '<thead>'
    + '<tr class="heat__grp-row"><td class="heat__corner"></td>'
    // Two colgroup heads — the wide-only columns and the base ones — so every
    // header row has the SAME visible column count as the body at every
    // width (one colspan over hidden columns made the fixed layout hand the
    // title column's width to the usual column). Both carry the label; the
    // wide-only one prints it for screen readers only.
    + (oldBefore ? '<th scope="colgroup" colspan="' + oldBefore + '" class="heat__grp heat__grp--old" data-old="1"><span class="pp-vh">' + e(groupLabel) + '</span></th>' : '')
    + (n ? '<th scope="colgroup" colspan="' + (n - oldBefore) + '" class="heat__grp">' + e(groupLabel) + '</th>' : '')
    + '<td class="heat__corner"></td></tr>'
    + '<tr><th scope="col" class="heat__subj-h">' + e(subjectLabel) + '</th>' + heads
    + '<th scope="col" class="heat__usual-h">' + e(usualLabel) + '</th></tr>'
    + '</thead><tbody>' + body + '</tbody></table></div>'
    + (legend ? '<div class="heat__legend">' + legend + '</div>' : '')
    + (footnote ? '<p class="heat__foot"><span class="heat__foot-t">' + e(footnote) + '</span>' + infoTip(footTip, { label: 'How the shading works' }) + '</p>' : '')
    + '</div>';
}

/** The legend swatches, in the order of the tint ladder (trusted HTML). */
export function heatLegend({ lead = '' } = {}) {
  const sw = (cls, label) => '<span class="heat__key"><span class="heat__sw heat__cell--' + cls + '" aria-hidden="true">'
    + _mark(cls) + '</span>' + e(label) + '</span>';
  return (lead ? '<span class="heat__key-lead">' + e(lead) + '</span>' : '')
    + sw('below', 'below its usual')
    + sw('usual', 'about usual')
    + sw('above1', 'above its usual')
    + sw('above2', 'far above')
    + sw('hatched', 'short or gap interval');
}
