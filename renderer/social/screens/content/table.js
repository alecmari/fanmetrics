// screens/content/table.js — U-32: CONTENT ▸ TABLE VIEW.
//
// CONTRACT: CONTENT-CALENDAR.html:1554-1690 (`renderTable`), :1648-1678 (row
// anatomy), :1518-1531 (the no-figures toggle), :1533-1552 (`pagerHTML`),
// :1616-1624 (`#tempty`), :1655-1665 (the collapsed cell), :1475-1499
// (`sortRows` + `thHTML`), :446-460 + :546-594 (the styles this partial ports
// into `styles/22-content-table.css`).
// The toolbar half of this view — the `#tbar2` sort chips and threshold ladder
// (`:524-541`, `:2419-2452`) — is NOT here: it is the shared bar's third row
// and lives in `filters.js` (`renderTbar2`), for the reason the artifact
// states above that block. This file reads the same store the toolbar writes.
//
// PURE. No DOM, no await, no window.api, no wall clock. One exported pane
// renderer, self-registered at import time through view.js's pane registry —
// the same self-register-at-import shape posts.js uses, so the chassis never
// imports a view module and the module DAG cannot cycle.
//
// THE THREE RULES THIS VIEW EXISTS FOR
//
//  1. THE COLLAPSED CELL IS AN ALL-FOUR TEST, NEVER AN ANY-ONE TEST.
//     "The four metric cells collapse into ONE `◌ no figures captured` cell
//      (colspan 4) ONLY when none of the four can print. If even one figure
//      exists, all four render and only the missing ones dash."
//     `_metaOnly()` below is the artifact's own `metaOnly` (`:1008-1010`):
//     NOT ONE of Views / Likes / Comments / Engagement can print. A row with
//     exactly one captured figure renders FOUR cells, three of them dashed —
//     and each dash carries its OWN reason, never a shared "not available".
//
//  2. SORTING IS ACROSS THE WHOLE RESULT, NOT THE PAGE. The sort runs over
//     every row the filters leave; the page is sliced afterwards. And a
//     missing metric is never "small": it leaves the ranking entirely and
//     lands at the bottom whichever way the arrow points (`:1483-1486`).
//
//  3. "AN UNMEASURED POST IS NOT A FAILING POST." A threshold can only judge
//     a post whose capture carries that metric, so the head reports two
//     numbers APART and never sums them: how many were measured and did not
//     clear the step, and how many were excluded because nothing was ever
//     captured for them. The arithmetic is closed — clearing rows +
//     measured-and-below + excluded = the posts the shared filter left.
//
// RECORDED DEVIATIONS (L1) AND CONTRACT QUESTIONS
//
//   D-U32-1  `_metaOnly()` is the artifact's FOUR-COLUMN test, while
//            filters.js's exported `passMeta`/`passTable` (U-30's file) test
//            `p.hasMetrics`, which the adapter sets from FIVE figure keys —
//            views/likes/comments PLUS shares/saves
//            (adapters/content-adapter.js:163,194). The two disagree for
//            exactly one shape of post: a placement whose capture returned
//            shares or saves but none of views/likes/comments. Such a row
//            CANNOT print any of the four columns, so the artifact both
//            collapses it and lets the toggle hide it; `hasMetrics` would
//            keep it. This view uses the four-column test for all three of
//            the things that must agree — the collapse, the count the chip
//            states, and the rows the toggle removes ("the number it states
//            is the number of rows it removes") — because a chip that says
//            "− 12 with no figures" and then removes 11 is the failure the
//            control exists to prevent. CQ-U32-1 (below) records the
//            remaining divergence, which is not this unit's to fix.
//
//   CQ-U32-1 filters.js's `passTable` (the predicate rail.js's
//            `pruneRailDetail` is handed) still uses the five-key
//            `hasMetrics`. For the shares/saves-only post above, with the
//            no-figures toggle ON, the table drops the row while the rail's
//            prune predicate would keep an open level-3 detail for it. The
//            fix is one word in U-30's file (`passMeta` testing the four
//            figure columns rather than `hasMetrics`), which is outside this
//            unit's writable list. Handed to U-90/U-91.
//
//   D-U32-2  The artifact recomputes `POPS.thr` / `POPS.meta` inside
//            `renderTable()` so those two popovers quote the live counts.
//            The port's popover registry (pop-keys.js, U-30's file) is a
//            static keyed registry, and both bodies are already registered
//            there with the artifact's verbatim honesty sentences. So the
//            LIVE numbers are carried by this view's own head chips instead
//            — the threshold chip states both numbers apart, on the surface,
//            where they do not need a hover to be read — and the popovers
//            carry the wording. Nothing is lost; it is relocated, and logged.
// ─────────────────────────────────────────────────────────────────────────────

import { escapeHtml, bidi } from '../../lib.js';
import { fmtCount, fmtDay } from '../../lib/passport-format.js';
import { sourceGlyph } from '../../components/passport.js';
import { table } from '../../components/kit/table.js';
import { sourceTrigger } from '../../components/kit/source-card.js';
import { stat } from '../../components/kit/stat.js';
import { numAttrs } from '../../components/number-menu.js';
import { hasPostFacts, postSourceId } from './posts.js';
import { platformName } from '../../adapters/_shared/passport.js';
import { publishShort, carriedFigure, absentFor } from '../../adapters/content-adapter.js';
import { gapMark, GAP_LABEL } from '../../components/kit/roll.js';
import { absentReason } from '../../lib/typed-null.js';
import { coverSlot } from '../../cover-slots.js';
// release-18 insights: the typical-range capsule under the views figure.
import { typicalCapsuleHTML } from './typical-capsule.js';
import { updatedLineHTML, newestOf } from '../../components/updated-line.js';
// 2026-09-25 optimize-16 w2a1: every number and date on this view goes
// through the format kernel (fmtCount, publishShort → fmtDay); views and likes
// are passport cells; absent cells use the fixed reason list.
const exact = (v) => fmtCount(v);
import { registerContentPane } from './view.js';
import { registerRailLevel } from './rail.js';
import {
  visiblePosts, passTh, thValue, thDef, thFmt, winDef, SORTLABEL, listCapped,
} from './filters.js';
import {
  condense, clip, engOf, engPct, NO_METRICS_REASON,
} from './post-detail.js';

// The artifact's `PER_PAGE` (:1500). The pager states the total either way, so
// a page never hides the size of the result.
export const PER_PAGE = 20;


// ---------------------------------------------------------------------------
// Small registers, all local — this file adds no shared vocabulary.
// ---------------------------------------------------------------------------


// "Sep 15" · "~Sep 14" (day only or estimated): the format kernel, 2026-09-25 w2a1.
function _rowDate(p) {
  return publishShort(p);
}

// UTC day-number for ordering. A post with no publish date has no position on
// the date axis; it sinks like any other missing value.
function _dnum(d) {
  const s = String(d || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}

// W1c FIX: `PLATFORM_META` entries are `{ name, short, hue }` (lib.js:19-24,
// and the lib.js:302-306 fallback is the same shape) — there is no `label`
// field on any entry, so the old `meta.label` branch was dead and every
// Platform cell (and the `platform` sort key below) printed the raw platform
// key. `meta.name` is the display name, exactly as calendar.js's own
// `_platName` already reads it.
function _platLabel(bp) {
  return platformName(bp) || String(bp || '');
}

function _handle(vm, pk) {
  // vm.handles is display-ready from the adapter (_handleDisplay): the `@` is
  // part of the string only when the stored value is genuinely an @handle.
  const h = (vm && vm.handles) ? vm.handles[pk] : null;
  return h ? String(h) : '';
}


const NO_COVER_REASON = 'A metrics capture reached this upload, but no cover image was stored for it.';

// W5-FIX-1: a cover IS on record but has not resolved through the
// main-process media:cover proxy/mediaCache yet (still fetching, or the
// fetch failed) — a different fact from NO_COVER_REASON above ("was not
// stored"), so it gets its own wording rather than falsely claiming absence.
const COVER_UNRESOLVED_REASON = 'A cover image is on record for this upload and is loading through the local '
  + 'cache. If this does not resolve, the proxy could not fetch it.';

// ---------------------------------------------------------------------------
// RULE 1 — what a row can show, asked of the RENDER (`:998-1010`).
// "Does a capture exist" and "can any figure column print" are different
// questions, and only the second one may decide how a row is drawn.
// ---------------------------------------------------------------------------

const FIGCOLS = Object.freeze(['views', 'likes', 'comments']);

export function hasAnyFigure(p) {
  if (!p) return false;
  return FIGCOLS.some((k) => p[k] != null) || engOf(p) != null;
}

// Metadata-only: not one of the four figure columns can print anything.
export function metaOnly(p) {
  return !hasAnyFigure(p);
}

// The no-figures toggle, on the four-column test (D-U32-1).
export function passMetaRows(fs, p) {
  if (!fs || !fs.hideMeta) return true;
  return !metaOnly(p);
}

// ---------------------------------------------------------------------------
// RULE 2 — the sort (`:1465-1491`).
// ---------------------------------------------------------------------------

export function sortKeyOf(vm, p, k) {
  switch (k) {
    case 'post': return `${_handle(vm, p.pk) || p.pk} ${p.caption || ''}`;
    case 'platform': return _platLabel(p.bp);
    case 'type': return p.type ? String(p.type).toLowerCase() : null;
    case 'date': return _dnum(p.d);
    case 'eng': return engOf(p);
    case 'views':
    case 'likes':
    case 'comments': {
      const v = p[k];
      return (v == null || !Number.isFinite(v)) ? null : v;
    }
    default: return _dnum(p.d);
  }
}

export function sortRows(fs, vm, rows) {
  const k = (fs && SORTLABEL[fs.sortK]) ? fs.sortK : 'date';
  const dir = (fs && fs.sortDir === 'asc') ? 1 : -1;
  // Newest-first, then universe index: a stable, meaningful tie-break that is
  // NOT flipped by the arrow — the artifact's own (`:1487-1489`).
  const tie = (a, b) => ((_dnum(b.d) || 0) - (_dnum(a.d) || 0)) || (a.id - b.id);
  return rows.slice().sort((a, b) => {
    const av = sortKeyOf(vm, a, k);
    const bv = sortKeyOf(vm, b, k);
    const an = av == null || av === '';
    const bn = bv == null || bv === '';
    // A missing metric is never "small" — it leaves the ranking entirely and
    // lands at the bottom whichever way the arrow points.
    if (an && bn) return tie(a, b);
    if (an) return 1;
    if (bn) return -1;
    let r = (typeof av === 'string') ? av.localeCompare(bv) : (av - bv);
    if (r === 0) r = tie(a, b);
    else r *= dir;
    return r;
  });
}

// ---------------------------------------------------------------------------
// THE RESULT. One derivation, so the head, the rows, the pager and the empty
// state can never disagree about what the table is showing.
// ---------------------------------------------------------------------------

/**
 * @returns {{
 *   base: object[], thRows: object[], rows: object[], page: object[],
 *   pageNo: number, pages: number,
 *   measured: number, excluded: number, belowTh: number,
 *   withFig: number, nMeta: number, md: {id:string,lab:string,noun:string}
 * }}
 */
export function tableResult(fs, vm) {
  const base = visiblePosts(fs, vm);
  const md = thDef(fs.thMetric);
  const thRows = base.filter((p) => passTh(fs, p));
  const rows = sortRows(fs, vm, thRows.filter((p) => passMetaRows(fs, p)));

  const pages = Math.max(1, Math.ceil(rows.length / PER_PAGE));
  const pageNo = Math.min(pages, Math.max(1, Number(fs.page) || 1));
  const page = rows.slice((pageNo - 1) * PER_PAGE, pageNo * PER_PAGE);

  // The threshold arithmetic, closed and reported apart (rule 3):
  //   thRows + belowTh + excluded === base
  const measured = base.filter((p) => thValue(fs, p) != null).length;
  const excluded = base.length - measured;
  const belowTh = measured - thRows.length;

  return {
    base,
    thRows,
    rows,
    page,
    pageNo,
    pages,
    measured,
    excluded,
    belowTh,
    withFig: rows.filter((p) => p.hasMetrics).length,
    // What the toggle governs, measured against the THRESHOLD's own result —
    // never the final one, so the toggle can never be reported as posts that
    // failed the step.
    nMeta: thRows.filter(metaOnly).length,
    md,
  };
}

// ---------------------------------------------------------------------------
// THE HEAD — count, window, the two threshold numbers apart, the basis door,
// and the no-figures toggle.
// ---------------------------------------------------------------------------

// "The chip is a CONTROL, not a caption: it states the count and takes it out
// of the result. The number it states is the number of rows it removes."
export function metaToggleHTML(fs, n) {
  const on = !!fs.hideMeta;
  if (!n && !on) return '';
  const title = on
    ? (n
      ? `${n} row${n === 1 ? '' : 's'} that cannot print a single figure ${n === 1 ? 'is' : 'are'} hidden. `
        + 'They are still on the record and still marked on the calendar. Click to show them again.'
      : 'No row in this result is missing every figure. Click to stop hiding them.')
    : `${n} row${n === 1 ? '' : 's'} in this result cannot print a single figure. Click to hide them — `
      + 'they stay on the record and on the calendar either way.';
  const label = on
    ? (n ? `+ ${exact(n) || '0'} with no figures hidden` : '+ show rows with no figures')
    : `− ${exact(n) || '0'} with no figures`;
  // The ⓘ sits INSIDE the chip, as the artifact draws it (`:1528`) — so it is
  // a <span data-action="pop"> and not a <button>: a native button nested in a
  // role="button" ancestor is invalid, and the chassis's own keydown activates
  // any focusable [data-action] inside `#content-page` regardless of tag.
  return `<span class="nchip tgl${on ? ' on' : ''}" data-action="metatoggle" role="button" tabindex="0"`
    + ` aria-pressed="${on}" title="${escapeHtml(title)}">${escapeHtml(label)}`
    + `<span class="ico" data-action="pop" data-pop="meta" role="button" tabindex="0"`
    + ` aria-label="What a row with no figures is, and what hiding it changes">ⓘ</span></span>`;
}

function _head(fs, vm, r) {
  const chips = [];

  // The window prints once: in the toolbar's Window menu (SCREEN-ANATOMY-17 §5).

  // The two numbers, apart. "did not clear 10K views" and "was never measured"
  // are different facts about a post, and they are never summed.
  if (fs.thStep != null) {
    const noun = r.md.noun.replace(/ (count|rate)$/, '');
    chips.push(`<button type="button" class="nchip" data-action="pop" data-pop="thr">`
      + `${escapeHtml(String(r.belowTh))} hidden by threshold · ${escapeHtml(String(r.excluded))} excluded — no `
      + `${escapeHtml(noun)} captured<i aria-hidden="true">ⓘ</i></button>`);
  }

  chips.push(`<button type="button" class="nchip nchip--neutral" data-action="pop" data-pop="basis">`
    + `ⓘ what this counts</button>`);

  // POLISH ITER-1 · L05 · B157 — the row tally is NOT restated here.
  // DESIGN-STANDARD §7 ("one primary focus per state — the eye must land
  // somewhere") + §10 (denominator craft). MEASURED BEFORE: the identical
  // fact appeared three times inside 173 vertical px on this view — the
  // toolbar at y=131 ("400 posts · 373 with figures", 13px bold), this pane
  // header at y=283 ("All posts · 400 rows · 373 with figures", 11px mono)
  // and the rail's own display figure at y=304 ("400" in Fraunces 30px over
  // the kicker "rows · 373 with figures"). The largest type on the screen was
  // a number already stated twice above it, so the rows — the actual subject
  // — had no focal anchor of their own.
  // The rail keeps the display-weight figure (it is the result of the filter
  // and the one place it is set as a focus); this header states its subject
  // only. The row count is NOT lost: it is one 30px numeral to the right on
  // the same screen, and the pager below still prints "rows N–M of T".
  return `<div class="tbl-head" id="content-thead">`
    + `<h2 class="tt">Uploads</h2>`
    + `<span class="tright">${chips.join('')}${metaToggleHTML(fs, r.nMeta)}</span>`
    + `</div>`;
}

// ---------------------------------------------------------------------------
// THE PAGER (`:1533-1552`). Windowed — `1 … 4 5 6 … 12` — and the total never
// hides behind a page.
// ---------------------------------------------------------------------------

export function pagerPages(pageNo, pages) {
  const win = new Set([1, pages, pageNo, pageNo - 1, pageNo + 1]);
  if (pageNo <= 3) [2, 3, 4].forEach((n) => win.add(n));
  if (pageNo >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach((n) => win.add(n));
  const nums = [...win].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = [];
  let last = 0;
  nums.forEach((n) => {
    if (n > last + 1) out.push(null); // a gap, drawn as an inert ellipsis
    out.push(n);
    last = n;
  });
  return out;
}

function _pager(total, pageNo, pages) {
  const from = total ? ((pageNo - 1) * PER_PAGE) + 1 : 0;
  const to = Math.min(pageNo * PER_PAGE, total);
  const nums = pagerPages(pageNo, pages).map((n) => (n == null
    ? '<span class="pgbtn gap" aria-hidden="true">…</span>'
    : `<button type="button" class="pgbtn${n === pageNo ? ' on' : ''}" data-action="page" data-p="${n}"`
      + `${n === pageNo ? ' aria-current="page"' : ''} aria-label="Page ${n}">${n}</button>`)).join('');

  if (pages <= 1) return '';
  return `<div class="tbl-pager" id="content-pager">`
    + `<span class="rng">rows <b>${escapeHtml(exact(from) || '0')}–${escapeHtml(exact(to) || '0')}</b>`
    + ` of <b>${escapeHtml(exact(total) || '0')}</b>`
    + (pages > 1 ? ` · page ${pageNo} of ${pages}` : '')
    + `</span>`
    + `<span class="pgs">`
    + `<button type="button" class="pgbtn step${pageNo <= 1 ? ' dis' : ''}" data-action="page" data-p="${pageNo - 1}"`
    + `${pageNo <= 1 ? ' aria-disabled="true"' : ''} aria-label="Previous page">‹ Prev</button>`
    + nums
    + `<button type="button" class="pgbtn step${pageNo >= pages ? ' dis' : ''}" data-action="page" data-p="${pageNo + 1}"`
    + `${pageNo >= pages ? ' aria-disabled="true"' : ''} aria-label="Next page">Next ›</button>`
    + `</span></div>`;
}

// ---------------------------------------------------------------------------
// THE TABLE ON K12 (1.9 Plan D Content Task 12). The kit draws the frame, the
// sortable header buttons (each a real <button data-action="sort"
// data-sort-key> inside a <th aria-sort>), the rows (data-row, data-action
// "row", one Tab stop entered on the first row, J/K and arrows through
// core/list-keys.js) and the gap mark for a missing figure. This file hands
// it the cells: the cover, the post (a real button naming the post by its
// caption, as a quote), platform, type, date and the four figures, each
// number in its number host (numAttrs, the artist named) with its source card
// trigger when the upload carries source facts.
//
// Recorded deviations from the U-32 port above: the kit has no colspan, so a
// row that can print no figure says "No figures captured" once in the Views
// cell and the other three figure cells draw the gap mark; and the kit header
// holds words only, so the engagement ⓘ is the legend's (press-only).
// ---------------------------------------------------------------------------

export const TABLE_ID = 'content-ptable';

// The order in words, for the caption when no header owns it (a sort key
// the table has no column for; sortRows then orders by date).
function _orderWords(fs) {
  return fs && fs.sortDir === 'asc' ? 'oldest first' : 'newest first';
}

export function tableCaption(fs) {
  const owned = !!(fs && SORTLABEL[fs.sortK]);
  return owned ? { text: 'Posts', hidden: true } : { text: `Posts, ${_orderWords(fs)}` };
}

function _coverCell(p, mediaCache) {
  const cachedCover = p.cover ? (mediaCache || {})[p.cover] : null;
  const hasCachedCover = cachedCover && cachedCover !== 'pending' && cachedCover !== 'error';
  if (hasCachedCover) return `<img src="${escapeHtml(cachedCover)}" alt="" loading="lazy" decoding="async">`;
  return p.cover
    ? `<span class="ph" title="${escapeHtml(COVER_UNRESOLVED_REASON)}"></span>`
    : `<span class="ph" title="${escapeHtml(p.hasMetrics ? NO_COVER_REASON : NO_METRICS_REASON)}"></span>`;
}

// The post cell: the platform line, then a real button that opens the row in
// the rail, named by the caption (the owner's words, drawn as a quote).
function _postCell(vm, p) {
  const cap = condense(p.caption, 120) || clip(p.caption, 120);
  const words = cap ? `<q class="ctnt-trow__q">${bidi(cap)}</q>` : '<span class="ctnt-trow__nocap">No caption</span>';
  return `<div class="h">${sourceGlyph(p.bp, { size: 'micro', label: false })}<span class="hh">${bidi(_handle(vm, p.pk) || p.pk)}</span>`
    + `<span class="hp"> · ${escapeHtml(_platLabel(p.bp))}${p.typeLabel ? ` ${escapeHtml(p.typeLabel)}` : ''}</span></div>`
    + `<button type="button" class="ctnt-trow__open c" data-action="row" data-i="${escapeHtml(String(p.id))}" tabindex="-1">${words}</button>`;
}

// One figure: the number in its host (numAttrs names the artist), the source
// trigger out of the Tab order when the upload carries facts. A figure the
// newest capture did not re-read but an earlier one did is drawn muted and
// dated; a figure never read is the kit gap mark (null, never 0).
function _figure(p, key, accountId) {
  const label = { views: 'Views', likes: 'Likes', comments: 'Comments' }[key];
  const plat = _platLabel(p.bp);
  const v = p[key];
  if (v != null && Number.isFinite(Number(v))) {
    const n = Number(v);
    const words = exact(n) || String(n);
    const src = hasPostFacts(p) ? postSourceId(p.postId) : null;
    const host = p.postId != null
      ? numAttrs({ ref: `content:post:${p.postId}:${key}`, value: n, label: `${label}, ${plat}`, asOf: p.capturedAt || null, src, accountId })
      : '';
    const num = src ? sourceTrigger({ id: src, label: words, inRow: true }) : `<span class="n">${escapeHtml(words)}</span>`;
    return { html: `<span class="ctnt-tnum"${host}>${num}</span>${key === 'views' ? typicalCapsuleHTML(p) : ''}` };
  }
  const c = carriedFigure(p, key);
  if (c) {
    return { html: `<span class="ctnt-tcarry"><span class="n">${escapeHtml(exact(c.n) || String(c.n))}</span></span>`
      + `<span class="ctnt-tcarry__d">${escapeHtml(fmtDay(c.day))}, not re‑read</span>` };
  }
  return _gap(p, key);
}

// A figure never read: the kit gap mark (never 0), named by its typed reason
// ("Instagram doesn't report this for photos") so the cause is kept.
function _gap(p, key) {
  const a = absentFor(p, key) || { reason: 'platform_silent', vars: null };
  const why = absentReason(a.reason, a.vars);
  return { html: why ? `<span title="${escapeHtml(why)}">${gapMark({ label: `${GAP_LABEL}: ${why}` })}</span>` : gapMark() };
}

function _engCell(p) {
  const e = engOf(p);
  const t = e == null ? '' : (engPct(e) || '');
  return t ? { html: `<span class="n">${escapeHtml(t)}</span>` } : null;
}

const COLUMNS = Object.freeze([
  { key: 'cover', label: 'Cover' },
  { key: 'post', label: 'Post', sortable: true },
  { key: 'platform', label: 'Platform', sortable: true },
  { key: 'type', label: 'Type', sortable: true },
  { key: 'date', label: 'Date', sortable: true },
  { key: 'views', label: 'Views', align: 'end', sortable: true },
  { key: 'likes', label: 'Likes', align: 'end', sortable: true },
  { key: 'comments', label: 'Comments', align: 'end', sortable: true },
  { key: 'eng', label: 'Engagement rate', align: 'end', sortable: true },
]);

export function tableRow(vm, p, { openId = null, mediaCache = {}, accountId = null } = {}) {
  const open = openId != null && openId === p.id;
  const date = _rowDate(p);
  // The cover is a slot (154-6 A1): when the media:cover proxy answers, the
  // one cell repaints itself instead of the app re-rendering.
  const cover = coverSlot(p.cover, () => _coverCell(p, mediaCache), mediaCache);
  const cells = {
    cover: { html: `<span class="tth">${cover}</span>` },
    post: { html: _postCell(vm, p) },
    platform: { html: `<span class="pl">${sourceGlyph(p.bp, { size: 'row', label: false })}<span>${escapeHtml(_platLabel(p.bp))}</span></span>` },
    type: p.typeLabel ? { html: `<span class="ty">${escapeHtml(p.typeLabel)}</span>` } : null,
    date: date ? { html: `<span class="dt">${escapeHtml(date)}</span>` } : null,
  };
  if (metaOnly(p)) {
    const why = p.hasMetrics
      ? 'This capture reached the upload and returned no views, likes or comments for it.'
      : NO_METRICS_REASON;
    cells.views = { html: `<span class="nofig" title="${escapeHtml(why)}">No figures captured</span>` };
    cells.likes = null; cells.comments = null; cells.eng = null;
  } else {
    cells.views = _figure(p, 'views', accountId);
    cells.likes = _figure(p, 'likes', accountId);
    cells.comments = _figure(p, 'comments', accountId);
    cells.eng = _engCell(p);
  }
  return {
    id: String(p.id),
    cells,
    dataAttrs: {
      i: String(p.id),
      'peek-action': 'peek-open',
      'peek-kind': 'post',
      'peek-id': p.postId != null ? String(p.postId) : null,
      open: open ? 'true' : null,
    },
  };
}

// ---------------------------------------------------------------------------
// THE PANE.
// ---------------------------------------------------------------------------

// The footer legend, VERBATIM (`:1682-1685`). It is the one line on this
// screen whose whole job is to state how the table may be read.
export const TABLE_LEGEND = 'One row per upload · sorted across the whole result, not the page · '
  + 'figures as captured, never added across platforms · days are Central time · '
  + 'a dash is a missing figure, not a zero';

export function renderContentTable(arg) {
  const { fs, vm, rail, ctx } = arg || {};
  if (!fs) return '';
  const r = tableResult(fs, vm);
  const head = _head(fs, vm, r);
  const openId = rail ? rail.tblPost : null;
  const mediaCache = (ctx && ctx.mediaCache) || {};
  const accountId = (ctx && ctx.activeArtistId) || (vm && vm.accountId) || null;

  const rows = r.page.map((p) => tableRow(vm, p, { openId, mediaCache, accountId }));
  let body = table({
    id: TABLE_ID,
    columns: COLUMNS,
    rows,
    sort: { key: fs.sortK, dir: fs.sortDir === 'asc' ? 'asc' : 'desc' },
    action: 'sort',
    rowAction: 'row',
    caption: tableCaption(fs),
    // C10 ride (C9 concern 7): on a capped list the empty line says what the
    // Posts grid says: it speaks for the posts read so far.
    empty: {
      line: listCapped(vm, winDef(fs, vm)) ? 'No posts match these filters in the posts read so far.' : 'No posts match these filters.',
      action: { label: 'Clear filters', action: 'reset' },
    },
  });

  // The row open in the rail keeps the in-plate selection (96-glass.css
  // `tr.open td`): the kit takes no row class, so the class is added to that
  // one row the way the kit's own specimens force a state.
  if (openId != null) {
    const rid = escapeHtml(String(openId));
    body = body.replace(`class="kit-table__row kit-table__row--act" data-row="${rid}"`,
      `class="kit-table__row kit-table__row--act open" aria-current="true" data-row="${rid}"`);
  }
  if (!r.rows.length) return `${head}${body}`;

  return `${head}${body}${_pager(r.rows.length, r.pageNo, r.pages)}`
    + `<div class="tbl-legend">${escapeHtml(TABLE_LEGEND)} `
    + `<button type="button" class="ico" data-action="pop" data-pop="eng"`
    + ` aria-label="How engagement rate is computed">ⓘ</button></div>`
    // release-18 insights (fix round 2): "Updated …" — the newest capture
    // behind the rows of this result (every page, not just this one).
    + updatedLineHTML(newestOf(r.rows.map((p) => (p && p.capturedAt ? String(p.capturedAt) : null))), { cls: 'ctnt-updated' });
}

// ---------------------------------------------------------------------------
// THE RAIL, LEVEL 1 — "This result" (`CONTENT-CALENDAR.html:2086-2111`,
// `renderTableRail`'s level-1 half).
//
// The table's rail has NO level 2: level 1 is the result summary and level 3
// is one row, which rail.js's dispatcher draws through the shared
// `renderRailPost` before it ever asks for this renderer. So this function is
// only ever called with no row open, and it does not branch on `tblPost`.
//
// Every number here is read from the SAME `tableResult()` the pane itself
// renders from, so the rail and the table can never disagree about how many
// rows the result has or how many of them carry figures.
// ---------------------------------------------------------------------------

function _railFrow(label, value, title) {
  return `<div class="frow"><span${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(label)}</span>`
    + `<span class="v">${value}</span></div>`;
}

// The by-account bars, over the ROWS THIS RESULT LEAVES — not the universe.
// Unlike the calendar rail's twin (which draws a ghost bar for the unfiltered
// month total), the artifact's table rail draws ONE bar per account, because
// the number beside it is already the result's own count and there is no
// second denominator on this surface to compare it against.
function _railAccountRows(fs, vm, rows) {
  const accounts = (vm && Array.isArray(vm.accounts)) ? vm.accounts : [];
  if (!accounts.length) {
    return '<div class="note">No account is on the roster for this workspace, so there is nothing to break this '
      + 'result down by.</div>';
  }
  const aAll = Object.create(null);
  for (const p of rows) aAll[p.pk] = (aAll[p.pk] || 0) + 1;
  const present = accounts.filter((pk) => aAll[pk]);
  if (!present.length) {
    return '<div class="note">No account has a row in this result.</div>';
  }
  const aMax = Math.max(1, ...present.map((pk) => aAll[pk]));
  return present.map((pk) => {
    const n = aAll[pk];
    const label = _handle(vm, pk) || pk;
    const title = `${label} · ${n} upload${n === 1 ? '' : 's'} in this result · click to isolate this account`;
    return `<button type="button" class="acctrow" data-action="acct" data-p="${escapeHtml(pk)}"`
      + ` title="${escapeHtml(title)}" aria-pressed="true">`
      + sourceGlyph(pk, { size: 'row', label: false })
      + `<span class="h">${escapeHtml(label)}</span>`
      + `<span class="n">${escapeHtml(exact(n) || String(n))}</span>`
      + `<span class="acctbar"><i class="fill" style="--w:${(n / aMax).toFixed(3)}"></i></span></button>`;
  }).join('');
}

// Task 12a: the result's two counts are kit stats (K13). They count rows of
// this result (the filters and window on screen), not a reading, so they
// carry no number menu and no source card. An empty result says so in one
// line with no second action: the table's own empty state offers Clear
// filters. On a capped list the line says what was read, as the table does.
const _count = (n) => exact(n) || String(n);

export function renderTableRail(arg) {
  const { fs, vm } = arg || {};
  if (!fs) return '';
  const r = tableResult(fs, vm);
  const head = '<div class="sect">This result '
    + '<button type="button" class="ico" data-action="pop" data-pop="basis" '
    + 'aria-label="What this table counts">ⓘ</button></div>';
  if (!r.rows.length) {
    const line = listCapped(vm, winDef(fs, vm)) ? 'No posts match these filters in the posts read so far.' : 'No posts match these filters.';
    return `${head}<p class="ctnt-rail__empty">${escapeHtml(line)}</p>`;
  }

  return head
    + '<div class="ctnt-railstats">'
    + stat({ label: 'Uploads in this result', value: r.rows.length, format: _count, size: 'lg' })
    + stat({ label: 'With figures', value: r.withFig, format: _count })
    + '</div>'
    + '<div class="railcounts">'
    + (fs.thStep != null
      ? _railFrow('Threshold', escapeHtml(`${r.md.lab} ≥ ${thFmt(r.md.id, fs.thStep)}`),
        'A threshold can only judge a post whose capture carries that metric.')
      : '')
    + '</div>'
    // Ported as drawn (L1): the artifact's table rail heads this section with a
    // bare "By account" — the ⓘ door the CALENDAR rail carries here is not on
    // this surface, and adding one would be a redesign.
    + '<div class="sect">By account</div>'
    + _railAccountRows(fs, vm, r.rows);
}

registerContentPane('table', renderContentTable);
registerRailLevel('table', 1, renderTableRail);
