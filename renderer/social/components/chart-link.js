// components/chart-link.js — U15 (2026-09-24 optimize-16): LINKED HOVER.
//
// Hover a date on one chart and every other date-axis chart on the screen
// shows that same date: a faint guide, a ring on each series, and the value.
// It answers "what did everything else look like that day?" without the reader
// lining charts up by eye.
//
// THE BUS. One tiny publish/subscribe channel keyed by ISO day. chart-tooltip.js
// publishes when the pointer (or the keyboard) lands on a dated point of a
// lineChart; this module's own DOM painter is the default subscriber. Anything
// else that draws a date axis (Today widgets built on charts-svg.js, a custom
// canvas) can subscribe with `subscribeLinkedHover(fn)` and follow along.
//
// WHO JOINS. A chart opts in by carrying dates: lineChart() stamps
// `data-link-dates` on its <svg> and `data-iso` on each hover point whenever it
// knows each point's calendar day (an explicit `dates` option, or ISO
// point labels). Charts on an index or "day 0…N" axis never join — their x is
// not a calendar, so a calendar date has no place on it.
//
// MATCHING. A daily chart and a weekly chart do not share points, so each chart
// answers with its OWN nearest dated point, and only when that point is within
// the chart's own typical spacing (one week for a weekly chart, one day for a
// daily one). A date outside a chart's range shows nothing on that chart —
// never a readout pinned to the nearest edge.
//
// MOTION. The overlay moves by CSS transform only (no layout, no reflow), and
// paints inside one requestAnimationFrame per pointer move. Its short glide is a
// token transition, so reduced motion and the Instant motion profile remove it
// with every other transition.
import { isoDay, isoDayMs, medianStepDays, DAY_MS } from './chart-dates.js';

// ── 1 · THE BUS (pure, testable without a document) ─────────────────────────

const _subs = new Set();
let _current = null; // { iso, source } | null

/** subscribeLinkedHover(fn) → unsubscribe. fn({ iso, source }) — iso null = cleared. */
export function subscribeLinkedHover(fn) {
  if (typeof fn !== 'function') return () => {};
  _subs.add(fn);
  return () => { _subs.delete(fn); };
}

/** The date currently being hovered anywhere, or null. */
export function currentLinkedHover() {
  return _current;
}

/**
 * publishLinkedHover(iso, source) — announce a hovered day. Repeats of the
 * same day from the same source are swallowed, so a pointer wiggling inside
 * one column costs nothing.
 */
export function publishLinkedHover(iso, source = null) {
  const day = isoDay(iso);
  if (!day) { clearLinkedHover(source); return; }
  if (_current && _current.iso === day && _current.source === source) return;
  _current = { iso: day, source };
  for (const fn of Array.from(_subs)) {
    try { fn(_current); } catch (_) { /* a broken subscriber never breaks hover */ }
  }
}

/** Clear the linked hover (only if `source` still owns it, when given). */
export function clearLinkedHover(source = null) {
  if (!_current) return;
  if (source && _current.source && _current.source !== source) return;
  _current = null;
  for (const fn of Array.from(_subs)) {
    try { fn({ iso: null, source }); } catch (_) { /* see above */ }
  }
}

/**
 * pickLinkedColumn(columns, iso) → the column to light up, or null.
 * `columns` = [{ iso, x, hits }] for ONE chart, any order. The tolerance is
 * that chart's own median spacing (≥ 1 day), and the date must fall inside the
 * chart's range widened by the same tolerance.
 */
export function pickLinkedColumn(columns, iso) {
  const t = isoDayMs(iso);
  const cols = (Array.isArray(columns) ? columns : []).filter((c) => c && isoDayMs(c.iso) !== null);
  if (t === null || !cols.length) return null;
  const step = medianStepDays(cols.map((c) => c.iso)) || 1;
  const tol = step * DAY_MS;
  let best = null;
  let bestD = Infinity;
  for (const c of cols) {
    const d = Math.abs(isoDayMs(c.iso) - t);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best && bestD <= tol ? best : null;
}

// ── 2 · THE DOM PAINTER (the default subscriber) ────────────────────────────

const SVG_NS = 'http://www.w3.org/2000/svg';
const LINKED_SELECTOR = 'svg.linechart[data-link-dates]';
const _painted = new Set();          // svgs currently carrying an overlay
let _raf = 0;
let _pendingIso = null;
let _pendingSource = null;

function _visible(el) {
  return !!(el && el.getClientRects && el.getClientRects().length);
}

// Every dated hit in one svg, grouped by x into columns. Hits in an inactive
// abs/idx layer are skipped the same way chart-tooltip.js skips them.
function _columns(svg) {
  const byX = new Map();
  for (const h of svg.querySelectorAll('.chart-hit[data-iso]')) {
    if (!_visible(h)) continue;
    const layer = h.closest('g.abs, g.idx');
    if (layer) {
      const cs = window.getComputedStyle(layer);
      if (cs.opacity === '0' || cs.display === 'none' || cs.visibility === 'hidden') continue;
    }
    const cx = parseFloat(h.getAttribute('cx'));
    const iso = h.getAttribute('data-iso');
    if (!Number.isFinite(cx) || !isoDay(iso)) continue;
    const key = Math.round(cx * 10) / 10;
    if (!byX.has(key)) byX.set(key, { iso, x: cx, hits: [] });
    byX.get(key).hits.push(h);
  }
  return Array.from(byX.values());
}

// A freshly created overlay carries `chart-link--enter` (transitions off) for
// its first paint, so the guide appears AT the date instead of gliding in from
// x = 0; every later paint on the same chart glides.
function _overlay(svg) {
  let g = svg.querySelector(':scope > g.chart-link');
  if (g) {
    if (g.classList) g.classList.remove('chart-link--enter');
    return g;
  }
  g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', 'chart-link chart-link--enter');
  g.setAttribute('aria-hidden', 'true');
  const guide = document.createElementNS(SVG_NS, 'line');
  guide.setAttribute('class', 'chart-link-guide');
  g.appendChild(guide);
  svg.appendChild(g);
  return g;
}

function _clearSvg(svg) {
  const g = svg && svg.querySelector && svg.querySelector(':scope > g.chart-link');
  if (g && g.parentNode) g.parentNode.removeChild(g);
  _painted.delete(svg);
}

function _paintSvg(svg, col) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  if (!vb || !vb.width) return;
  const padT = parseFloat(svg.getAttribute('data-pad-t') || '28');
  const padB = parseFloat(svg.getAttribute('data-pad-b') || '38');
  const padR = parseFloat(svg.getAttribute('data-pad-r') || '24');
  const g = _overlay(svg);
  const guide = g.querySelector('.chart-link-guide');
  guide.setAttribute('x1', '0');
  guide.setAttribute('x2', '0');
  guide.setAttribute('y1', String(padT));
  guide.setAttribute('y2', String(vb.height - padB));
  guide.style.transform = `translate(${col.x.toFixed(1)}px, 0px)`;

  // One ring + value per series point in the column, reusing nodes so the
  // move is a transform change rather than a rebuild.
  const pts = Array.from(g.querySelectorAll('.chart-link-pt'));
  const flip = col.x > vb.width - padR - 64;
  col.hits.forEach((h, i) => {
    let pt = pts[i];
    if (!pt) {
      pt = document.createElementNS(SVG_NS, 'g');
      pt.setAttribute('class', 'chart-link-pt');
      const ring = document.createElementNS(SVG_NS, 'circle');
      ring.setAttribute('class', 'chart-link-ring');
      ring.setAttribute('r', '4');
      const val = document.createElementNS(SVG_NS, 'text');
      val.setAttribute('class', 'chart-link-val');
      val.setAttribute('dominant-baseline', 'middle');
      pt.appendChild(ring);
      pt.appendChild(val);
      g.appendChild(pt);
    }
    const cy = parseFloat(h.getAttribute('cy'));
    const color = h.getAttribute('data-cc') || 'var(--accent)';
    const ring = pt.querySelector('.chart-link-ring');
    const val = pt.querySelector('.chart-link-val');
    ring.style.stroke = color;
    // textContent — never innerHTML — so a value string can carry no markup.
    val.textContent = h.getAttribute('data-cv') || '';
    val.setAttribute('x', flip ? '-8' : '8');
    val.setAttribute('text-anchor', flip ? 'end' : 'start');
    pt.style.transform = `translate(${col.x.toFixed(1)}px, ${Number.isFinite(cy) ? cy.toFixed(1) : '0'}px)`;
    pt.style.display = '';
  });
  for (let i = col.hits.length; i < pts.length; i += 1) pts[i].style.display = 'none';
  _painted.add(svg);
}

// Column maps are read once per hover session (cleared when the hover ends),
// and every svg is READ before any svg is WRITTEN — so a paint never forces a
// layout between two measurements.
let _colCache = new WeakMap();

function _paintAll(iso, source) {
  if (typeof document === 'undefined') return;
  const root = document.getElementById('app') || document;
  const svgs = Array.from(root.querySelectorAll(LINKED_SELECTOR));
  const plan = [];
  for (const svg of svgs) {
    if (svg === source || !_visible(svg)) continue;
    let cols = _colCache.get(svg);
    if (!cols) { cols = _columns(svg); _colCache.set(svg, cols); }
    const col = pickLinkedColumn(cols, iso);
    if (col) plan.push([svg, col]);
  }
  const live = new Set(plan.map((p) => p[0]));
  for (const svg of Array.from(_painted)) {
    if (!live.has(svg)) _clearSvg(svg);
  }
  for (const [svg, col] of plan) _paintSvg(svg, col);
}

function _clearAll() {
  for (const svg of Array.from(_painted)) _clearSvg(svg);
  _colCache = new WeakMap();
}

function _onBus(evt) {
  if (typeof window === 'undefined') return;
  _pendingIso = evt.iso;
  _pendingSource = evt.source;
  if (_raf) return;
  const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
  _raf = raf(() => {
    _raf = 0;
    if (_pendingIso) _paintAll(_pendingIso, _pendingSource);
    else _clearAll();
  });
}

let _painterOn = false;
/** Install the default DOM painter (idempotent). chart-tooltip.js calls this at boot. */
export function initLinkedHoverPainter() {
  if (_painterOn || typeof document === 'undefined') return;
  _painterOn = true;
  subscribeLinkedHover(_onBus);
}

/** The ISO day a lineChart hover point carries, or null. */
export function hitIso(hit) {
  if (!hit || typeof hit.getAttribute !== 'function') return null;
  return isoDay(hit.getAttribute('data-iso'));
}

/** Does this svg take part in linked hover? */
export function isLinkedChart(svg) {
  return !!(svg && typeof svg.hasAttribute === 'function' && svg.hasAttribute('data-link-dates'));
}
