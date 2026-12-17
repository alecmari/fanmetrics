// renderer/social/screens/explore/report/sheet-pack.js — fit the report onto
// paper by MEASURING it, once, before anything prints.
//
// Owner 2026-10-12: "make sure it adjusts to be as perfectly formatted as
// possible … i want it to look good every time and maximize space." Fixed print
// rules were tuned on one artist's week, so a slide that missed by a line still
// left half a sheet blank. Two measured passes replace the guesswork, neither
// of which renders a PDF:
//
//   THE PDF (paginateExportHtml) — the exact export HTML is laid out once in a
//   hidden, script-less frame at the printed content box (SHEET_GEOMETRY:
//   Letter less the printer's margins) and cut into units: the cover, a slide
//   (a list slide's cards one by one), or one block of a long section (an
//   opener travels with its first block or card; a long table continues
//   between rows, never leaving one row alone). A page break is set before each unit that would not fit what is
//   left of the current page, and the frame's own marked-up document is what
//   prints.
//
//   THE PREVIEW (measurePreviewPlan) — the editable document is laid out once
//   off-screen in the app's own report styles (they space a section more
//   loosely than print does) and its pages are packed IN ORDER onto Letter
//   sheets: a page joins the current sheet when it fits, else it starts the
//   next. Cached by composition, so it is measured before the first paint.

import { renderReportDocument, SHEET_GEOMETRY } from './document.js';

const PX_PER_IN = 96;
const PX_PER_MM = PX_PER_IN / 25.4;
// A few pixels of headroom: the frame and the printer are the same engine,
// but a sub-pixel rounding at the foot must not push a unit onto a page of its
// own.
const SAFETY_PX = 8;
const CACHE_MAX = 8;
// Share of a page added to a tall unit's estimated last-page height.
const TALL_SLACK = 0.12;
const LOAD_TIMEOUT_MS = 4000;
const FONTS_TIMEOUT_MS = 1500;

// A table needs this many rows before it may continue onto a next page.
const MIN_SPLIT_ROWS = 6;
// The cards a list slide may be divided between (each card stays whole).
const SPLIT_CARDS = '.rpt-mtg-hist > .rpt-mtg-hist-post, .rpt-mtg-comments > .rpt-mtg-comment';

const _plans = new Map(); // key → preview sheet plan ({ sheets, tall })
const _inflight = new Map(); // key → Promise<plan|null>

/**
 * packSheets(items, geometry) → { sheets: [[0, 1, 2], [3], …], tall: [i, …] }
 * items: [{ h: px, kind: 'cover'|'meeting'|… }] in document order. Pure.
 * A page that fits a sheet stays whole and joins the current sheet when it
 * fits there, else it starts the next one. A page TALLER than a sheet is
 * listed in `tall` and starts a sheet; later pages may use what is left after
 * it. Nothing is ever reordered.
 */
export function packSheets(items, { capacity, gap, coverGap = gap } = {}) {
  const list = Array.isArray(items) ? items : [];
  const cap = Number(capacity) > 0 ? Number(capacity) : Infinity;
  const sheets = [];
  const tall = [];
  let cur = [];
  let used = 0;
  list.forEach((it, i) => {
    const h = Math.max(0, Number(it && it.h) || 0);
    if (h > cap) {
      if (cur.length) sheets.push(cur);
      cur = [i];
      tall.push(i);
      used = Math.min(cap, (h % cap) + TALL_SLACK * cap);
      return;
    }
    if (!cur.length) { cur = [i]; used = h; return; }
    const prev = list[cur[cur.length - 1]];
    const g = prev && prev.kind === 'cover' ? coverGap : gap;
    if (used + g + h <= cap) { cur.push(i); used += g + h; return; }
    sheets.push(cur);
    cur = [i];
    used = h;
  });
  if (cur.length) sheets.push(cur);
  return { sheets, tall };
}

/**
 * markPageBreaks(units, capacity) → indices that start a printed page.
 * units: [{ start, bottom, el, host?, lead? }] in document order, in one continuous
 * flow's coordinates. `el.classList` receives 'rpt-break' (a page starts here)
 * and 'rpt-tall' (this unit is taller than a page and runs on); a card's
 * `host` slide receives 'rpt-split' when a break falls inside it; `lead` is
 * what the printer repeats above a unit that starts a page (a table header).
 */
export function markPageBreaks(units, capacity) {
  const list = Array.isArray(units) ? units : [];
  const cap = Number(capacity) > 0 ? Number(capacity) : Infinity;
  const breaks = [];
  let top = list.length ? list[0].start : 0;
  list.forEach((u, i) => {
    const h = u.bottom - u.start;
    if (i > 0 && u.bottom - top > cap) {
      if (u.el && u.el.classList) u.el.classList.add('rpt-break');
      // A break between two cards of one slide lets that slide divide.
      if (u.host && u.host.classList) u.host.classList.add('rpt-split');
      breaks.push(i);
      top = u.start - (u.lead || 0);
    }
    if (h > cap) {
      if (u.el && u.el.classList) u.el.classList.add('rpt-tall');
      // What its last printed page still holds is an estimate (the printer
      // moves whole rows and charts down), so it is counted generously.
      top = u.bottom - Math.min(cap, (h % cap) + TALL_SLACK * cap);
    }
  });
  return breaks;
}

/** The numbers both passes measure against, in CSS px, from the one geometry
 *  document.js prints. */
export function sheetMetrics(geom = SHEET_GEOMETRY) {
  return {
    width: Math.round(geom.widthIn * PX_PER_IN),
    capacity: geom.heightIn * PX_PER_IN - SAFETY_PX,
    gap: (geom.gapMm + geom.ruleMm) * PX_PER_MM,
    coverGap: geom.gapMm * PX_PER_MM,
  };
}

/** The preview cache key: what was composed, what is pinned into it, and how
 *  it is dressed. Cheap — it never touches the rendered HTML. */
export function sheetPlanKey(composeKey, { pins = null, orgName = '', preset = '' } = {}) {
  if (!composeKey) return null;
  let pinSig = '';
  try { pinSig = JSON.stringify(pins || []); } catch { pinSig = String(Array.isArray(pins) ? pins.length : 0); }
  return String(composeKey) + '|' + pinSig + '|' + String(orgName || '') + '|' + String(preset || '');
}

/** The preview plan already measured for this key, or null. Synchronous. */
export function cachedSheetPlan(key) {
  return key && _plans.has(key) ? _plans.get(key) : null;
}

/**
 * measurePreviewPlan(key, doc, { orgName, preset }) → Promise<plan | null>
 * The preview's sheets: the editable document (remove buttons, seams and all)
 * laid out once off-screen at the sheet's content width, in the app's report
 * styles, and packed against the Letter box. Cached by key. Null (the pages
 * then stand alone) when there is no DOM or nothing measures.
 */
export function measurePreviewPlan(key, doc, { orgName = '', preset = '' } = {}) {
  if (!key || !doc || doc.ok !== true) return Promise.resolve(null);
  if (_plans.has(key)) return Promise.resolve(_plans.get(key));
  if (_inflight.has(key)) return _inflight.get(key);
  const job = _measurePreview(doc, { orgName, preset })
    .catch(() => null)
    .then((plan) => {
      _inflight.delete(key);
      if (plan) {
        _plans.set(key, plan);
        while (_plans.size > CACHE_MAX) _plans.delete(_plans.keys().next().value);
      }
      return plan;
    });
  _inflight.set(key, job);
  return job;
}

/**
 * paginateExportHtml(html) → Promise<string | null>
 * The PDF with its page breaks decided by measurement (see the header). Null
 * when there is no DOM, the frame never loads or nothing measures — the caller
 * then prints the flowing document unchanged.
 */
export async function paginateExportHtml(html) {
  if (typeof document === 'undefined' || !document.body || typeof html !== 'string') return null;
  const m = sheetMetrics();
  const frame = document.createElement('iframe');
  // No allow-scripts: the frame only lays out. allow-same-origin lets this
  // module read the layout back and mark the breaks.
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:' + m.width + 'px;height:'
    + Math.round(m.capacity) + 'px;border:0;visibility:hidden;pointer-events:none';
  const loaded = new Promise((resolve) => {
    frame.addEventListener('load', () => resolve(true), { once: true });
    setTimeout(() => resolve(false), LOAD_TIMEOUT_MS);
  });
  frame.srcdoc = html;
  document.body.appendChild(frame);
  try {
    if (!(await loaded)) return null;
    const d = frame.contentDocument;
    const win = frame.contentWindow;
    if (!d || !win) return null;
    if (d.fonts && d.fonts.ready) await Promise.race([d.fonts.ready, _wait(FONTS_TIMEOUT_MS)]);
    const units = _printUnits(d, win);
    if (!units.length || !units.some((u) => u.bottom > u.start)) return null;
    markPageBreaks(units, m.capacity);
    return '<!doctype html>' + d.documentElement.outerHTML;
  } finally {
    frame.remove();
  }
}

function _wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// The print units, in the flowing layout's coordinates. A page's `start` is
// where its content begins once a break has removed its rule.
function _printUnits(d, win) {
  const px = (v) => parseFloat(v) || 0;
  const units = [];
  for (const page of d.querySelectorAll('.rpt-doc > .rpt-page')) {
    const pr = page.getBoundingClientRect();
    const cs = win.getComputedStyle(page);
    const pageStart = pr.top + px(cs.paddingTop) + px(cs.borderTopWidth);
    const arts = page.getAttribute('data-page-kind') === 'sections'
      ? Array.from(page.querySelectorAll(':scope > .rpt-section'))
      : [];
    const blocks = arts.map((a) => Array.from(a.querySelectorAll(':scope > .rpt-section-body > .rpt-content > .rpt-block')));
    if (!arts.length || blocks.every((b) => !b.length)) {
      // A slide that is a list of big cards (older posts, comments) may go on
      // to the next page between two cards; its heading stays with the first.
      const cards = Array.from(page.querySelectorAll(SPLIT_CARDS));
      if (cards.length < 2) { units.push({ el: page, start: pageStart, bottom: pr.bottom }); continue; }
      cards.forEach((c, ci) => {
        const cr = c.getBoundingClientRect();
        units.push({
          el: ci === 0 ? page : c,
          host: ci === 0 ? null : page,
          start: ci === 0 ? pageStart : cr.top,
          bottom: ci === cards.length - 1 ? pr.bottom : cr.bottom,
        });
      });
      continue;
    }
    arts.forEach((a, ai) => {
      const ar = a.getBoundingClientRect();
      // A bridge sentence leads into the section after it, so a break before
      // the section goes before its bridge.
      const prev = a.previousElementSibling;
      const lead = ai > 0 && prev && prev.classList.contains('rpt-bridge') ? prev : a;
      const artEl = ai === 0 ? page : lead;
      const artStart = ai === 0 ? pageStart : lead.getBoundingClientRect().top;
      const artBottom = ai === arts.length - 1 ? pr.bottom : ar.bottom;
      const bl = blocks[ai];
      if (!bl.length) { units.push({ el: artEl, start: artStart, bottom: artBottom }); return; }
      bl.forEach((b, bi) => {
        const segs = _blockSegments(b);
        segs.forEach((g, gi) => {
          const first = bi === 0 && gi === 0;
          const last = bi === bl.length - 1 && gi === segs.length - 1;
          units.push({
            el: first ? artEl : g.el,
            start: first ? artStart : g.start,
            bottom: last ? artBottom : g.bottom,
            lead: first ? 0 : (g.lead || 0),
          });
        });
      });
    });
  }
  return units;
}

// A block with one long table may continue between rows: its title, header
// and first two rows stay together, its last two rows stay with what follows
// them, and the printer repeats the header on the next page. Anything else is
// one segment.
function _blockSegments(b) {
  const br = b.getBoundingClientRect();
  const whole = [{ el: b, start: br.top, bottom: br.bottom }];
  const tables = b.querySelectorAll('table');
  if (tables.length !== 1) return whole;
  const rows = Array.from(tables[0].querySelectorAll(':scope > tbody > tr'));
  if (rows.length < MIN_SPLIT_ROWS) return whole;
  const rect = rows.map((r) => r.getBoundingClientRect());
  const n = rows.length;
  const segs = [{ el: b, start: br.top, bottom: rect[1].bottom }];
  // A row that starts a page sits under the repeated header.
  const thead = tables[0].querySelector(':scope > thead');
  const lead = thead ? thead.getBoundingClientRect().height : 0;
  for (let i = 2; i < n - 2; i++) segs.push({ el: rows[i], start: rect[i].top, bottom: rect[i].bottom, lead });
  segs.push({ el: rows[n - 2], start: rect[n - 2].top, bottom: br.bottom, lead });
  return segs;
}

async function _measurePreview(doc, { orgName, preset }) {
  if (typeof document === 'undefined' || !document.body) return null;
  // Each page on a sheet of its own, so every page is dressed exactly as it
  // is on a shared sheet (no paper of its own, the sheet's content width).
  const probe = renderReportDocument(doc, { editable: true, orgName, preset });
  const total = Number((/data-pages="(\d+)"/.exec(probe) || [])[1]) || 0;
  if (!total) return null;
  const one = { sheets: Array.from({ length: total }, (_, i) => [i]), tall: [] };
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  host.style.cssText = 'position:fixed;left:-20000px;top:0;visibility:hidden;pointer-events:none';
  host.innerHTML = renderReportDocument(doc, { editable: true, orgName, preset, sheets: one });
  document.body.appendChild(host);
  try {
    if (document.fonts && document.fonts.ready) await Promise.race([document.fonts.ready, _wait(FONTS_TIMEOUT_MS)]);
    const pages = Array.from(host.querySelectorAll('.rpt-sheet > .rpt-page'));
    if (pages.length !== total) return null;
    const items = pages.map((p) => ({ h: p.getBoundingClientRect().height, kind: p.getAttribute('data-page-kind') || '' }));
    if (!items.some((it) => it.h > 0)) return null;
    return packSheets(items, sheetMetrics());
  } finally {
    host.remove();
  }
}

/** Test seam: forget every measured plan. */
export function _resetSheetPlansForTests() { _plans.clear(); _inflight.clear(); }
