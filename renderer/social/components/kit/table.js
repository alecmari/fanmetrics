// components/kit/table.js — K12, the sortable table (1.9 Plan B, Task 17;
// docs/PLAN-1.9.md §K12; mockups/1.9/design-direction.html "table").
//
//   table({ id, columns, rows, sort, action, rowAction, caption, empty }) -> string
//
// THE FRAME. A scroll region (`role="region"`, `tabindex="0"`, named by its
// caption through aria-labelledby, `data-list-keys` for the arrow-key engine
// of Task 21) around a real <table> with a real <caption>. The region is the
// root, class `kit-table`, id `id`; the caption's id is `<id>-caption`. The
// head is sticky inside the region on an opaque plane. The region scrolls
// when the caller bounds it: set the custom property `--kit-table-max` (a
// block size, from tokens) on the region or any ancestor. The region carries
// data-scroll-preserve="<id>-rows", so a redraw (a sort) keeps its place.
//
// ARGUMENTS
//   id        required; the region's id.
//   caption   required; a string (shown) or { text, hidden: true } (kept for
//             readers, hidden from the eye with the kit's one hidden class).
//   columns   required, one or more [{ key, label, align, sortable, format, width }]:
//             · key and label required; keys are unique.
//             · align 'start' (default) | 'end'. 'end' is for numbers: the
//               header and the cells are right-aligned with tabular figures.
//             · sortable: the header is a <button type="button"> inside the
//               <th scope="col">, carrying data-action="<action>" and
//               data-sort-key="<key>"; Enter and Space are a real button's.
//               The <th> carries aria-sort (ascending | descending | none).
//               A header without sortable has no button and no aria-sort.
//             · format(value) -> text: any function (lib/passport-format.js
//               ones fit); the kit calls it and escapes the result. It is
//               guarded: a format that throws, or returns anything but a
//               string or a number, or only whitespace, draws the gap mark.
//             · width: a length token that exists, from the space family
//               (--space-1 … --space-8) or the control-height family (--ctl-h,
//               --ctl-h-sm, --ctl-h-lg), drawn as var(--…); or a plain CSS
//               length ('96px', '40%', '12ch', '8rem', '6em'); it goes on a
//               <col>. Anything else throws (a programming error).
//   rows      [{ id, cells: { [key]: value }, dataAttrs }]. id required.
//             A cell value is printed as text (escaped) after `format`. A null
//             or undefined value, a non-finite number, or a format result of
//             null, '' or the absent dash prints the K13 gap mark, never 0 and
//             never a blank cell; the number 0 prints as zero. With no
//             format, only a non-blank string or a finite number prints: an
//             object, a boolean or an array is a gap too.
//             A cell is read from the row's OWN properties only (a key such
//             as "constructor" with no value of its own is a gap).
//             A cell value of { html } is the ONE trusted-markup path: markup
//             the caller already rendered (a tile, an avatar, a stat), passed
//             through as it stands, the way sheet() takes `body`. Never put
//             unescaped user data in it. An { html } whose html is not a
//             string is a gap. The table never throws from a cell.
//             dataAttrs is { name: value }, written as data-<name>="…"
//             (escaped); a bad name, or `row` / `action`, throws.
//   sort      { key, dir: 'asc' | 'desc' } | null. Exactly one <th> then has
//             an aria-sort other than none. A key that is not a sortable
//             column (a saved sort whose column has gone) draws the table
//             unsorted: every sortable header aria-sort="none", no arrow
//             (ruling R121). Another dir throws (a programming error).
//             The next direction is the screen's business, not the kit's.
//   action    the sort buttons' data-action; required when a column is sortable.
//   rowAction optional. Every row carries data-row="<id>" and tabindex="-1".
//             With rowAction each row also carries data-action="<rowAction>",
//             is a target (a hover plane, the pointer) and the FIRST row has
//             tabindex="0" so the list is entered there by Tab; from then on
//             core/list-keys.js owns the roving tabindex (J and K move it,
//             Enter fires the row's action). Without it rows have no hover
//             plane.
//   empty     a K17 emptyState() model, drawn in one full-width cell under the
//             head when `rows` is empty. No rows and no `empty` throws: a table
//             may not be silently blank.
//
// THE DIRECTION MARK is an arrow on the 16 grid at stroke 1.6, aria-hidden,
// shown only on the sorted column (up for ascending, turned for descending)
// and, quietly, on hover and focus of the others. The direction itself is
// carried by aria-sort, which the arrow's CSS reads, so the two cannot differ.
//
// Pure kit module: imports only from components/kit/ and lib/passport-format.js.

import { escapeHtml } from './_html.js';
import { gapMark } from './roll.js';
import { emptyState } from './empty.js';
import { ABSENT, fmtCount } from '../../lib/passport-format.js';

export const TABLE_ALIGNS = Object.freeze(['start', 'end']);
const SORT_WORDS = Object.freeze({ asc: 'ascending', desc: 'descending' });
const DATA_NAME = /^[a-z][a-z0-9-]*$/;
// The length token families that exist (00-base.css): space and control height.
const TOKEN_WIDTH = /^--(space-[1-8]|ctl-h(-sm|-lg)?)$/;
const LENGTH_WIDTH = /^\d+(\.\d+)?(px|rem|em|ch|%)$/;

const ARROW = '<svg class="kit-table__arr" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"'
  + ' stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M8 12.5v-9M4.5 7 8 3.5 11.5 7"/></svg>';

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

function widthCss(width) {
  const w = String(width).trim();
  if (TOKEN_WIDTH.test(w)) return `var(${w})`;
  if (LENGTH_WIDTH.test(w)) return w;
  throw new Error(`table: width "${w}" must be a length token (--space-1 … --space-8, --ctl-h, --ctl-h-sm, --ctl-h-lg) or a CSS length (96px, 40%, 12ch)`);
}

function dataAttrsHtml(dataAttrs) {
  if (dataAttrs == null) return '';
  let out = '';
  for (const [name, value] of Object.entries(dataAttrs)) {
    if (!DATA_NAME.test(name)) throw new Error(`table: data attribute name "${name}" must be lowercase letters, digits and hyphens`);
    if (name === 'row' || name === 'action') throw new Error(`table: data-${name} is set by the kit, not through dataAttrs`);
    if (value == null) continue;
    out += ` data-${name}="${escapeHtml(value)}"`;
  }
  return out;
}

function columnsOf(columns) {
  if (!Array.isArray(columns) || columns.length === 0) throw new Error('table: columns is a list of one or more { key, label }');
  const seen = new Set();
  return columns.map((c) => {
    const key = text(c && c.key);
    const label = text(c && c.label);
    if (!key || !label) throw new Error('table: every column has a key and a label');
    if (seen.has(key)) throw new Error(`table: column key "${key}" is used twice`);
    seen.add(key);
    const align = c.align == null ? 'start' : c.align;
    if (!TABLE_ALIGNS.includes(align)) throw new Error(`table: unknown align "${align}" (one of ${TABLE_ALIGNS.join(', ')})`);
    if (c.format != null && typeof c.format !== 'function') throw new Error(`table: format of "${key}" is a function`);
    return { key, label, align, sortable: !!c.sortable, format: c.format || null, width: c.width == null ? null : widthCss(c.width) };
  });
}

// The cell's own value: a key the row does not hold itself (an inherited
// "constructor", "toString") is no value.
function ownCell(cells, key) {
  return cells && typeof cells === 'object' && Object.hasOwn(cells, key) ? cells[key] : undefined;
}

// What a format may hand back: a string with something in it, or a finite number.
function printable(out) {
  if (typeof out === 'number') return Number.isFinite(out);
  return typeof out === 'string' && out.trim() !== '' && out !== ABSENT;
}

function cellHtml(col, value) {
  if (value && typeof value === 'object' && 'html' in value) return typeof value.html === 'string' ? value.html : gapMark();
  if (value === null || value === undefined) return gapMark();
  if (typeof value === 'number' && !Number.isFinite(value)) return gapMark();
  // No format: only a string with something in it or a finite number prints
  // (an object, a boolean, an array or a blank string draws the gap mark).
  if (!col.format) return printable(value) ? escapeHtml(String(value)) : gapMark();
  let out;
  try { out = col.format(value); } catch (_) { return gapMark(); }
  if (!printable(out)) return gapMark();
  return escapeHtml(String(out));
}

const endCls = (col) => (col.align === 'end' ? ' kit-table__c--end' : '');

function headHtml(col, sort, action) {
  if (!col.sortable) return `<th scope="col" class="kit-table__h${endCls(col)}"><span class="kit-table__lbl">${escapeHtml(col.label)}</span></th>`;
  const dir = sort && sort.key === col.key ? SORT_WORDS[sort.dir] : 'none';
  return `<th scope="col" class="kit-table__h${endCls(col)}" aria-sort="${dir}">`
    + `<button type="button" class="kit-table__sort" data-action="${escapeHtml(action)}" data-sort-key="${escapeHtml(col.key)}">`
    + `<span class="kit-table__lbl">${escapeHtml(col.label)}</span>${ARROW}</button></th>`;
}

/** table({ id, columns, rows, sort, action, rowAction, caption, empty }) -> string. See the header. */
export function table({ id, columns, rows, sort = null, action, rowAction, caption, empty } = {}) {
  const tid = text(id);
  if (!tid) throw new Error('table: id is required');
  const capText = text(caption && typeof caption === 'object' ? caption.text : caption);
  if (!capText) throw new Error('table: caption is required (it names the scroll region)');
  const capHidden = !!(caption && typeof caption === 'object' && caption.hidden);
  const cols = columnsOf(columns);
  const act = text(action);
  if (cols.some((c) => c.sortable) && !act) throw new Error('table: a sortable column needs an action for its header button');
  let shown = null;
  if (sort != null) {
    if (!SORT_WORDS[sort.dir]) throw new Error(`table: sort dir "${sort.dir}" must be asc or desc`);
    // Ruling R121: a key that is not a sortable column draws unsorted.
    if (cols.some((c) => c.sortable && c.key === sort.key)) shown = sort;
  }
  const list = Array.isArray(rows) ? rows : [];
  if (list.length === 0 && (empty === null || empty === undefined)) throw new Error('table: no rows and no empty state (a table may not be silently blank)');
  const ra = text(rowAction);

  const colgroup = cols.some((c) => c.width)
    ? `<colgroup>${cols.map((c) => (c.width ? `<col style="inline-size: ${escapeHtml(c.width)}">` : '<col>')).join('')}</colgroup>`
    : '';
  const head = `<thead><tr>${cols.map((c) => headHtml(c, shown, act)).join('')}</tr></thead>`;

  let body;
  if (list.length === 0) {
    body = `<tbody><tr class="kit-table__empty"><td colspan="${cols.length}">${emptyState(empty)}</td></tr></tbody>`;
  } else {
    body = '<tbody>' + list.map((r, i) => {
      const rid = text(r && r.id);
      if (!rid) throw new Error('table: every row has an id');
      const cells = (r && r.cells) || {};
      const attrs = ra
        ? ` class="kit-table__row kit-table__row--act" data-row="${escapeHtml(rid)}" tabindex="${i === 0 ? '0' : '-1'}" data-action="${escapeHtml(ra)}"`
        : ` class="kit-table__row" data-row="${escapeHtml(rid)}" tabindex="-1"`;
      return `<tr${attrs}${dataAttrsHtml(r.dataAttrs)}>`
        + cols.map((c) => `<td class="kit-table__c${endCls(c)}">${cellHtml(c, ownCell(cells, c.key))}</td>`).join('')
        + '</tr>';
    }).join('') + '</tbody>';
  }

  const capId = `${tid}-caption`;
  return `<div class="kit-table" id="${escapeHtml(tid)}" role="region" tabindex="0" aria-labelledby="${escapeHtml(capId)}" data-list-keys data-scroll-preserve="${escapeHtml(tid)}-rows">`
    + '<table class="kit-table__t">'
    + `<caption id="${escapeHtml(capId)}" class="kit-table__cap${capHidden ? ' kit-vh' : ''}">${escapeHtml(capText)}</caption>`
    + colgroup + head + body
    + '</table></div>';
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze([
  'rest', 'sorted-asc', 'sorted-desc', 'header-hover', 'header-pressed', 'header-focus',
  'row-hover', 'row-pressed', 'row-focus', 'with-gaps', 'no-row-action', 'empty', 'region-focus',
]);

const spec = (state, label, html) => Object.freeze({ state, label, html });

const COLUMNS = Object.freeze([
  { key: 'title', label: 'Release', sortable: true },
  { key: 'artist', label: 'Artist', sortable: true },
  { key: 'gained', label: 'Gained', align: 'end', sortable: true, format: (v) => (v > 0 ? `+${fmtCount(v)}` : fmtCount(v)) },
  { key: 'tracks', label: 'Tracks reported', align: 'end' },
]);

const RELEASES = Object.freeze([
  { id: 'low-tide', cells: { title: 'Low Tide', artist: 'Mara Vale', gained: 12480, tracks: 9 } },
  { id: 'paper-moons', cells: { title: 'Paper Moons', artist: 'The Hollow Pines', gained: 8215, tracks: 12 } },
  { id: 'northbound', cells: { title: 'Northbound', artist: 'Ivy Calder', gained: 3960, tracks: 4 } },
  { id: 'glasshouse', cells: { title: 'Glasshouse', artist: 'Mara Vale', gained: 1702, tracks: 1 } },
  { id: 'saltwater', cells: { title: 'Saltwater', artist: 'June Arden', gained: 640, tracks: 6 } },
  { id: 'kites', cells: { title: 'Kites', artist: 'Ivy Calder', gained: 212, tracks: 3 } },
  { id: 'late-light', cells: { title: 'Late Light', artist: 'The Hollow Pines', gained: 0, tracks: 2 } },
]);

const by = (key, dir) => [...RELEASES].sort((a, b) => {
  const x = a.cells[key];
  const y = b.cells[key];
  const d = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
  return dir === 'asc' ? d : -d;
});

// One id per specimen: the page draws them all at once.
const tbl = (state, over) => table({
  id: `kit-table-${state}`, caption: { text: 'Releases by streams gained', hidden: true }, columns: COLUMNS,
  rows: RELEASES.slice(0, 4), action: 'kit-table-sort', rowAction: 'kit-table-open', ...over,
});

// The forcing classes the page shows a state with (the live :hover, :active
// and :focus-visible share their rules in 13-kit-table.css).
const forceSort = (html, key, cls) => html.replace(`class="kit-table__sort" data-action="kit-table-sort" data-sort-key="${key}"`,
  `class="kit-table__sort ${cls}" data-action="kit-table-sort" data-sort-key="${key}"`);
const forceRegion = (html, id, cls) => html.replace(`class="kit-table" id="${id}"`, `class="kit-table ${cls}" id="${id}"`);
const forceRow = (html, id, cls) => html.replace(`class="kit-table__row kit-table__row--act" data-row="${id}"`,
  `class="kit-table__row kit-table__row--act ${cls}" data-row="${id}"`);

// The rest specimen is bounded (five rows' worth) so its sticky head can be
// seen to stay while the rows scroll under it.
const bounded = (html) => `<div style="--kit-table-max: calc(var(--ctl-h) * 5)">${html}</div>`;

export const SPECIMENS = Object.freeze([
  spec('rest', 'At rest, unsorted: seven rows in a bounded region, the head stays as they scroll',
    bounded(tbl('rest', { rows: RELEASES }))),
  spec('sorted-asc', 'Sorted by release, alphabetical: the arrow points up', tbl('sorted-asc', { sort: { key: 'title', dir: 'asc' }, rows: by('title', 'asc').slice(0, 4) })),
  spec('sorted-desc', 'Sorted by gained, most first: the arrow turns down', tbl('sorted-desc', { sort: { key: 'gained', dir: 'desc' }, rows: by('gained', 'desc').slice(0, 4) })),
  spec('header-hover', 'A header under the pointer: a plane and a quiet arrow',
    forceSort(tbl('header-hover', { sort: { key: 'gained', dir: 'desc' }, rows: by('gained', 'desc').slice(0, 4) }), 'artist', 'is-hover')),
  spec('header-pressed', 'A header pressed: a deeper plane',
    forceSort(tbl('header-pressed', { sort: { key: 'gained', dir: 'desc' }, rows: by('gained', 'desc').slice(0, 4) }), 'artist', 'is-pressed')),
  spec('header-focus', 'A header with keyboard focus: the ring and a quiet arrow',
    forceSort(tbl('header-focus', { sort: { key: 'gained', dir: 'desc' }, rows: by('gained', 'desc').slice(0, 4) }), 'artist', 'is-focus')),
  spec('row-hover', 'A row under the pointer: a plane change only', forceRow(tbl('row-hover', {}), 'paper-moons', 'is-hover')),
  spec('row-pressed', 'A row pressed: a deeper plane, nothing moves', forceRow(tbl('row-pressed', {}), 'paper-moons', 'is-pressed')),
  spec('row-focus', 'A row with keyboard focus: the ring inside its own box', forceRow(tbl('row-focus', {}), 'paper-moons', 'is-focus')),
  spec('with-gaps', 'Missing values print the gap mark; a stated zero prints zero', tbl('with-gaps', {
    rowAction: undefined,
    rows: [
      { id: 'low-tide', cells: { title: 'Low Tide', artist: 'Mara Vale', gained: 12480, tracks: null } },
      { id: 'kites', cells: { title: 'Kites', artist: 'Ivy Calder', gained: null, tracks: 3 } },
      { id: 'late-light', cells: { title: 'Late Light', artist: 'The Hollow Pines', gained: 0, tracks: 0 } },
    ],
  })),
  spec('no-row-action', 'Rows with no action: no plane, no pointer', tbl('no-row-action', { rowAction: undefined })),
  spec('empty', 'No rows: the head stays, the empty state fills the body', tbl('empty', {
    rows: [], empty: { line: 'No releases gained streams this week.', action: { label: 'Capture now', action: 'kit-capture' } },
  })),
  spec('region-focus', 'The scroll region with keyboard focus: a ring around its edge',
    forceRegion(tbl('region-focus', {}), 'kit-table-region-focus', 'is-focus')),
]);
