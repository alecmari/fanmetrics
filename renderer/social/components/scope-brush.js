// components/scope-brush.js — W-INT-3 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 4 SCOPE, §7 W-INT-3). Drag-to-set-scope on any participating
// chart's x-axis.
//
// GESTURE: pointerdown inside a `<svg class="linechart">` wrapped by
// `[data-scope-brush]` starts a drag; pointermove live-updates a highlight
// band (an SVG overlay, no render() per frame — the explicit answer to the
// per-keystroke cap in INTERACTION-SPEC §9 verification item 7: "drag is
// island-local, commit is one render"); pointerup COMMITS the scope — exactly
// once, via the normal `data-action` dispatch pipeline (house law: no
// bespoke handler path). A drag shorter than a couple of pixels (a click, not
// a drag) is a no-op — it does not clear or narrow the scope.
//
// HOW THE COMMIT REACHES THE NORMAL DISPATCHER WITHOUT A NEW HANDLER PATH:
// this module never calls into app.js's dispatch()/getRegisteredAction()
// directly (no component does — see chart-tooltip.js's identical posture: it
// is a pure hover/read module with no commit path at all). Instead, on
// pointerup it synthesizes a real, momentary `<button data-action="scope-set"
// data-start="..." data-end="...">` element, appends it to the document,
// fires a genuine `click` on it, and removes it on the same tick. The
// EXISTING document-level click listener (app.js's bindEvents(), wired at
// boot) picks this up exactly like any other button in the app — so the
// commit runs through the SAME `registerActions`/`handleAction` pipeline
// every other `data-action` does, with zero new dispatch code.
//
// COORDINATE MAPPING: reuses the SAME data-pad-l/r/t/b attrs
// components/chart-lines.js's lineChart() already stamps on its root <svg>
// (chart-tooltip.js's own `_updateOverlay` reads the identical attrs), so a
// brush works on any lineChart without that chart doing anything extra beyond
// opting in via the `[data-scope-brush]` wrapper + carrying
// `data-scope-dates` (a JSON array of the chart's own x-axis date strings, one
// per plotted column — the SAME `dates`/`pointLabels` array the caller already
// built for the chart, serialized once onto the wrapper) so this module can
// resolve a drag's pixel position to a real calendar date without recomputing
// anything the caller doesn't already know.
//
// REDUCED MOTION: this module has no CSS keyframe of its own to gate — the
// live drag-band mutation is a direct attribute set (not a transition/
// animation), so it already renders instantly regardless of
// prefers-reduced-motion. Kept explicit (matching geo-map-interactions.js /
// counter-island.js's own per-module matchMedia check convention) only for the
// completion pulse on commit, which IS a CSS transition and is skipped when
// reduced motion is requested.
//
// initScopeBrush() is idempotent; call it once at boot, beside
// initChartTooltip()/initChartHover() (app.js).
import { escapeHtml } from '../lib.js';

let _inited = false;

// Drag state (module-level — mirrors chart-tooltip.js's own module-level
// _tip/_lastHit posture; there is at most one active drag in the app at a
// time, same "one thing can be mid-gesture" invariant as the rest of the UI).
let _dragSvg = null;
let _dragSourceEl = null; // the [data-scope-brush] wrapper (carries data-scope-dates + data-scope-action)
let _dragStartX = null; // client X at pointerdown
let _dragBand = null; // <rect class="scope-brush-band"> injected into the svg
let _dragReadout = null; // <text class="scope-brush-readout"> — the live start–end date label
let _dragDates = null; // the wrapper's serialized date axis, resolved once at pointerdown

const SVG_NS = 'http://www.w3.org/2000/svg';
const MIN_DRAG_PX = 4; // shorter than this reads as a click, not a drag — no-op

function _reducedMotion() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function _lineChartSvg(el) {
  let node = el;
  while (node && node !== document) {
    if (node.tagName === 'svg' && node.classList && node.classList.contains('linechart')) return node;
    node = node.parentNode;
  }
  return null;
}

function _brushWrapper(el) {
  return el && typeof el.closest === 'function' ? el.closest('[data-scope-brush]') : null;
}

// Map a client X inside `svg` to a 0..1 plot fraction, using the SAME
// data-pad-l/data-pad-r attrs lineChart() already stamps (chart-tooltip.js's
// `_updateOverlay` reads the identical pair). Clamped to [0,1] so a drag past
// either edge still resolves to that edge, never an out-of-range value.
function _fracForClientX(svg, clientX) {
  const rect = svg.getBoundingClientRect();
  if (rect.width === 0) return null;
  const vb = svg.viewBox && svg.viewBox.baseVal;
  const svgW = (vb && vb.width) || rect.width;
  const scaleX = rect.width / svgW;
  const padL = parseFloat(svg.getAttribute('data-pad-l') || '0');
  const padR = parseFloat(svg.getAttribute('data-pad-r') || '0');
  const plotW = svgW - padL - padR;
  if (plotW <= 0) return null;
  const xSvg = (clientX - rect.left) / scaleX;
  const frac = (xSvg - padL) / plotW;
  return Math.max(0, Math.min(1, frac));
}

function _ensureBand(svg) {
  if (_dragBand && _dragBand.parentNode === svg) return _dragBand;
  const vb = svg.viewBox && svg.viewBox.baseVal;
  const padT = parseFloat(svg.getAttribute('data-pad-t') || '0');
  const padB = parseFloat(svg.getAttribute('data-pad-b') || '0');
  const svgH = (vb && vb.height) || 0;
  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('class', 'scope-brush-band');
  rect.setAttribute('y', String(padT));
  rect.setAttribute('height', String(Math.max(0, svgH - padT - padB)));
  rect.setAttribute('x', '0');
  rect.setAttribute('width', '0');
  svg.appendChild(rect);
  _dragBand = rect;
  return rect;
}

// ONE SPINE (DESIGN-SPEC "Timeline / the Spine"): "metric + event lanes share
// one axis, one crosshair, today marker, BRUSH-RANGE READOUT". The readout is
// the drag's own answer to "what am I about to scope to?" — without it the
// band is a coloured rectangle and the user only learns the resolved range
// AFTER committing. It shows the SAME two real, already-plotted dates
// _nearestDateForFrac() will commit (never an interpolated date), so the
// preview and the commit can never disagree.
function _ensureReadout(svg) {
  if (_dragReadout && _dragReadout.parentNode === svg) return _dragReadout;
  const text = document.createElementNS(SVG_NS, 'text');
  text.setAttribute('class', 'scope-brush-readout');
  text.setAttribute('text-anchor', 'middle');
  svg.appendChild(text);
  _dragReadout = text;
  return text;
}

function _updateReadout(svg, lo, hi, padL, plotW) {
  if (!_dragDates || !_dragDates.length) return;
  const d0 = _nearestDateForFrac(_dragDates, lo);
  const d1 = _nearestDateForFrac(_dragDates, hi);
  if (!d0 || !d1) return;
  const startIso = d0 <= d1 ? d0 : d1;
  const endIso = d0 <= d1 ? d1 : d0;
  const padT = parseFloat(svg.getAttribute('data-pad-t') || '0');
  const text = _ensureReadout(svg);
  // textContent, never innerHTML — the dates are internally-derived strings,
  // and this keeps the module free of any markup-building path at all.
  text.textContent = `${startIso} → ${endIso}`;
  // Centre on the band, clamped inside the plot so a drag near either edge
  // keeps the label readable instead of clipping past the axis.
  const mid = padL + ((lo + hi) / 2) * plotW;
  const half = Math.min(plotW / 2, (text.textContent.length * 6.2) / 2);
  const x = Math.max(padL + half, Math.min(mid, padL + plotW - half));
  text.setAttribute('x', String(Number(x).toFixed(1)));
  text.setAttribute('y', String(Number(Math.max(10, padT + 12)).toFixed(1)));
}

function _updateBand(svg, frac0, frac1) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  const svgW = (vb && vb.width) || 0;
  const padL = parseFloat(svg.getAttribute('data-pad-l') || '0');
  const padR = parseFloat(svg.getAttribute('data-pad-r') || '0');
  const plotW = svgW - padL - padR;
  const band = _ensureBand(svg);
  const lo = Math.min(frac0, frac1);
  const hi = Math.max(frac0, frac1);
  band.setAttribute('x', String(padL + lo * plotW));
  band.setAttribute('width', String(Math.max(0, (hi - lo) * plotW)));
  _updateReadout(svg, lo, hi, padL, plotW);
}

function _removeBand() {
  if (_dragBand && _dragBand.parentNode) _dragBand.parentNode.removeChild(_dragBand);
  _dragBand = null;
  if (_dragReadout && _dragReadout.parentNode) _dragReadout.parentNode.removeChild(_dragReadout);
  _dragReadout = null;
}

// Resolve the wrapper's serialized date axis (JSON array of ISO day strings,
// one per plotted x column). Malformed/absent → null (honest no-op — the
// drag still visually tracks, but a release with no resolvable dates commits
// nothing rather than guessing).
function _datesFor(wrapper) {
  const raw = wrapper && wrapper.dataset ? wrapper.dataset.scopeDates : null;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch (_) {
    return null;
  }
}

// frac (0..1) → nearest real date string in `dates` (the chart's own x-axis
// union — never an interpolated date the chart didn't actually plot).
function _nearestDateForFrac(dates, frac) {
  if (!Array.isArray(dates) || !dates.length) return null;
  const idx = Math.round(frac * (dates.length - 1));
  const clamped = Math.max(0, Math.min(dates.length - 1, idx));
  return dates[clamped] || null;
}

// Commit the drag by firing a real click on a momentary data-action button —
// see the module header comment for why this is the sanctioned "reach the
// normal dispatcher" shape (no bespoke handler path, no new commit code in
// app.js).
function _commit(wrapper, startIso, endIso) {
  if (!wrapper || !startIso || !endIso || typeof document === 'undefined') return;
  const action = wrapper.dataset.scopeAction || 'scope-set';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.style.display = 'none';
  btn.setAttribute('data-action', action);
  btn.setAttribute('data-start', String(startIso));
  btn.setAttribute('data-end', String(endIso));
  document.body.appendChild(btn);
  btn.click();
  btn.remove();
}

// Tear down the in-progress drag's overlay + module state. Called at the end
// of every pointerup/pointercancel regardless of whether a commit happened —
// the commit itself (when it happens) is fired BEFORE this runs, via _commit().
function _endDrag() {
  _removeBand();
  _dragSvg = null;
  _dragSourceEl = null;
  _dragStartX = null;
  _dragDates = null;
}

function onPointerDown(ev) {
  const wrapper = _brushWrapper(ev.target);
  if (!wrapper) return;
  const svg = _lineChartSvg(ev.target);
  if (!svg) return;
  _dragSvg = svg;
  _dragSourceEl = wrapper;
  _dragStartX = ev.clientX;
  // Resolve the date axis ONCE per drag (not per pointermove frame) — the
  // readout and the commit then read the identical array.
  _dragDates = _datesFor(wrapper);
  // No band yet — only appears once the pointer has actually moved past the
  // click-vs-drag threshold (onPointerMove creates it lazily via _ensureBand).
}

function onPointerMove(ev) {
  if (!_dragSvg || _dragStartX == null) return;
  const dx = Math.abs(ev.clientX - _dragStartX);
  if (dx < MIN_DRAG_PX) return; // still reads as a click, not a drag yet
  const f0 = _fracForClientX(_dragSvg, _dragStartX);
  const f1 = _fracForClientX(_dragSvg, ev.clientX);
  if (f0 == null || f1 == null) return;
  _updateBand(_dragSvg, f0, f1);
}

function onPointerUp(ev) {
  if (!_dragSvg || !_dragSourceEl || _dragStartX == null) {
    _endDrag();
    return;
  }
  const dx = Math.abs(ev.clientX - _dragStartX);
  const svg = _dragSvg;
  const wrapper = _dragSourceEl;
  if (dx >= MIN_DRAG_PX) {
    const f0 = _fracForClientX(svg, _dragStartX);
    const f1 = _fracForClientX(svg, ev.clientX);
    const dates = _datesFor(wrapper);
    if (f0 != null && f1 != null && dates) {
      const d0 = _nearestDateForFrac(dates, f0);
      const d1 = _nearestDateForFrac(dates, f1);
      const startIso = d0 <= d1 ? d0 : d1;
      const endIso = d0 <= d1 ? d1 : d0;
      // Completion pulse: a brief opacity flash on the band before it's torn
      // down, purely cosmetic — skipped under reduced motion (the commit
      // itself is instant and unaffected either way).
      if (_dragBand && !_reducedMotion()) {
        _dragBand.classList.add('scope-brush-band--commit');
      }
      _commit(wrapper, startIso, endIso);
    }
  }
  _endDrag();
}

export function initScopeBrush() {
  if (_inited) return;
  _inited = true;
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointermove', onPointerMove, true);
  document.addEventListener('pointerup', onPointerUp, true);
  // A drag that ends outside the window (pointer released off-page) must
  // still clean up the band rather than leaving a stuck overlay.
  document.addEventListener('pointercancel', () => _endDrag(), true);
}

// scopeBrushAttrs(dates, { action }) → the data-* attribute string a view
// interpolates onto the chart WRAPPER (the element around the <svg
// class="linechart">, not the svg itself) to opt it into brush-to-scope.
// `dates` is the SAME date-string array (one per plotted x column) the
// caller already passed to lineChart() as `pointLabels`/`dates` — serialized
// once so this module can resolve a drag position to a real, already-plotted
// date without recomputing anything. Escaped defensively (dates are
// internally-derived, never raw user text, but this follows the same
// defensive-escape convention chart-island.js's chartIslandAttrs uses).
export function scopeBrushAttrs(dates, { action = 'scope-set' } = {}) {
  const safeDates = Array.isArray(dates) ? dates.filter((d) => typeof d === 'string') : [];
  const json = escapeHtml(JSON.stringify(safeDates));
  return `data-scope-brush="1" data-scope-dates="${json}" data-scope-action="${escapeHtml(action)}"`;
}
