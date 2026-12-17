// components/chart-hover.js — Chart interactivity layer (DESIGN-V5-SIGNAL §5).
//
// Provides hover crosshair + floating multi-series tip + keyboard navigation +
// legend dimming for the dashboard reach chart and trends classic chart.
//
// Boot: call initChartHover() once at app start (idempotent). It wires a
// MutationObserver on #app (same pattern as chart-anim.js) that automatically
// attaches hover behaviour to any element with data-chart-hover='{"buckets":…}'.
//
// Charts embed their bucket+series data as JSON in data-chart-hover on the
// wrapper div; the observer parses it and calls attachChartHover(). No global
// document.mousemove — listeners live on the container element.
//
// Pure-function exports (jsdom-free, tested in tests/chart-hover.test.js):
//   nearestBucketIdx(buckets, frac)
//   buildTipHtml(activeBucket, series, bucketIdx)
//   stepBucket(current, direction, total)

import { escapeHtml } from '../lib.js';
import { onAppCommit, hasChildListChange, addedMatching } from '../core/commit-hook.js';

// ── Module state ──────────────────────────────────────────────────────────────

let _inited = false;
let _tip = null;
let _activeContainer = null;
const _rafIds = new WeakMap();
const _bucketState = new WeakMap(); // containerEl → current active bucket idx | null
const _dataMap = new WeakMap(); // containerEl → { buckets, series }
const _listeners = new WeakMap(); // containerEl → { move, leave, keydown }
const _crosshairs = new WeakMap(); // containerEl → SVGLineElement[] (one per spine member)
let _dimmedEl = null; // chart root currently being legend-dimmed
let _legendInit = false;

// ── Pure functions (exported for testing) ─────────────────────────────────────

/**
 * Returns the index of the bucket whose xFrac is closest to `frac`.
 * buckets: Array<{ xFrac: number, ... }>
 */
export function nearestBucketIdx(buckets, frac) {
  if (!buckets || !buckets.length) return 0;
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < buckets.length; i++) {
    const d = Math.abs((buckets[i].xFrac || 0) - frac);
    if (d < bestDist) { bestDist = d; best = i; }
  }
  return best;
}

/**
 * Build the floating tip card HTML string.
 * activeBucket: { label: string, xFrac: number }
 * series: Array<{ name: string, color: string, values: Array<string|null> }>
 * bucketIdx: number — index into each series' values array
 */
export function buildTipHtml(activeBucket, series, bucketIdx) {
  if (!activeBucket) return '';
  const dateRow = `<div class="sct-head">${escapeHtml(String(activeBucket.label || ''))}</div>`;
  const rows = (series || []).map((s) => {
    const val = s.values && s.values[bucketIdx];
    if (val == null) return '';
    return `<div class="sct-row"><span class="sct-dot" style="background:${escapeHtml(s.color || 'var(--accent)')}"></span><span class="sct-name">${escapeHtml(String(s.name || ''))}</span><span class="sct-val">${escapeHtml(String(val))}</span></div>`;
  }).filter(Boolean).join('');
  return dateRow + rows;
}

/**
 * Returns the next active bucket index after an arrow-key step.
 * direction: 'left' | 'right'
 * Returns a clamped index; when current is null, returns 0 (right) or total-1 (left).
 */
export function stepBucket(current, direction, total) {
  if (!total) return 0;
  if (current == null || current < 0) return direction === 'left' ? total - 1 : 0;
  if (direction === 'left') return Math.max(0, current - 1);
  return Math.min(total - 1, current + 1);
}

// ── Tip DOM ───────────────────────────────────────────────────────────────────

function _ensureTip() {
  if (_tip && document.body.contains(_tip)) return _tip;
  _tip = document.createElement('div');
  _tip.className = 'sig-chart-tip';
  _tip.setAttribute('role', 'tooltip');
  // U3.3 correctness fix: this element is the ONLY carrier of the readout on
  // this engine's keyboard path (stepBucket ← Arrow keys), and `aria-live="off"`
  // guaranteed that path was silent — a keyboard user could move the crosshair
  // and be told nothing. `polite` is the correct value for a readout that
  // updates in response to the user's own key press. (See chart-tooltip.js's
  // `#sa-chart-live` for the debounced version of the same idea; this engine is
  // currently UNREACHABLE — no call site emits the `data-chart-hover` attribute
  // its observer keys on — so this is a correctness repair to dead code, NOT a
  // wiring change. Flagged for U4.3.)
  _tip.setAttribute('aria-live', 'polite');
  _tip.style.cssText = 'position:fixed;display:none;pointer-events:none;z-index:9999;';
  document.body.appendChild(_tip);
  return _tip;
}

function _positionTip(tip, clientX, clientY) {
  const GAP = 16;
  const PAD = 6;
  const vw = window.innerWidth || 800;
  const vh = window.innerHeight || 600;
  const w = tip.offsetWidth || 170;
  const h = tip.offsetHeight || 80;
  let x = clientX + GAP;
  let y = clientY - Math.round(h / 2);
  if (x + w + PAD > vw) x = clientX - w - GAP;
  if (x < PAD) x = PAD;
  if (y + h + PAD > vh) y = vh - h - PAD;
  if (y < PAD) y = PAD;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function _showTip(containerEl, idx, clientX, clientY) {
  const data = _dataMap.get(containerEl);
  if (!data || !data.buckets || !data.buckets[idx]) return;
  const tip = _ensureTip();
  tip.innerHTML = buildTipHtml(data.buckets[idx], data.series, idx);
  tip.style.display = 'block';
  _activeContainer = containerEl;
  _bucketState.set(containerEl, idx);
  if (clientX != null) requestAnimationFrame(() => _positionTip(tip, clientX, clientY));
}

function _hideTip(containerEl) {
  if (_tip) _tip.style.display = 'none';
  _removeCrosshair(containerEl);
  if (containerEl) _bucketState.delete(containerEl);
  if (_activeContainer === containerEl) _activeContainer = null;
}

// ── Crosshair ─────────────────────────────────────────────────────────────────

// ONE SPINE (DESIGN-SPEC "Timeline / the Spine"): "metric + event lanes share
// one axis, ONE CROSSHAIR, today marker, brush-range readout". A container
// wrapped by (or itself carrying) `data-chart-spine` — see chart-trace.js's
// spineAttrs() — broadcasts the active x-fraction to EVERY kit SVG inside that
// wrapper: the metric lineChart and the capture-cadence rail both stamp the
// same data-pad-l/r/t/b geometry contract, so one fraction resolves correctly
// on each without any per-surface special-casing.
//
// BYTE-COMPAT: a container with no spine ancestor resolves to exactly the one
// `svg.linechart` it always did, with the same `chart-hover-crosshair` class —
// the pre-existing single-chart behaviour is unchanged.
const _SPINE_MEMBER_SELECTOR = 'svg.linechart, svg.cadence-rail-track';

function _spineSvgs(containerEl) {
  if (!containerEl) return [];
  const root = (typeof containerEl.closest === 'function' && containerEl.closest('[data-chart-spine]'))
    || containerEl;
  const found = Array.from(root.querySelectorAll(_SPINE_MEMBER_SELECTOR));
  if (found.length) return found;
  const own = containerEl.querySelector && containerEl.querySelector('svg.linechart');
  return own ? [own] : [];
}

function _updateCrosshair(containerEl, xFrac) {
  const svgs = _spineSvgs(containerEl);
  if (!svgs.length) return;

  let lines = _crosshairs.get(containerEl);
  if (!Array.isArray(lines)) lines = [];

  const next = [];
  svgs.forEach((svg, i) => {
    const vb = svg.viewBox && svg.viewBox.baseVal;
    if (!vb || !vb.width) return;
    // Read SVG padding from data attributes written by lineChart /
    // captureCadenceRail (data-pad-l etc.). The historical fallbacks are
    // lineChart's own defaults, kept so a chart predating the stamped attrs
    // still gets a correctly-placed crosshair.
    const padL = parseFloat(svg.getAttribute('data-pad-l') || '54');
    const padR = parseFloat(svg.getAttribute('data-pad-r') || '24');
    const padT = parseFloat(svg.getAttribute('data-pad-t') || '28');
    const padB = parseFloat(svg.getAttribute('data-pad-b') || '38');
    const plotW = vb.width - padL - padR;
    const plotH = vb.height - padT - padB;
    const x = (padL + (xFrac || 0) * plotW).toFixed(1);

    let line = lines[i];
    if (!line || !svg.contains(line)) {
      line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('class', 'chart-hover-crosshair');
      svg.appendChild(line);
    }
    line.setAttribute('x1', x);
    line.setAttribute('x2', x);
    line.setAttribute('y1', String(padT));
    line.setAttribute('y2', String(padT + plotH));
    next.push(line);
  });

  // Any line left over from a previous, longer spine (a lane strip that was
  // toggled off between renders) is torn down rather than orphaned.
  lines.forEach((line) => {
    if (next.indexOf(line) === -1 && line && line.parentNode) line.parentNode.removeChild(line);
  });
  _crosshairs.set(containerEl, next);
}

function _removeCrosshair(containerEl) {
  const lines = containerEl && _crosshairs.get(containerEl);
  if (Array.isArray(lines)) {
    lines.forEach((line) => {
      if (line && line.parentNode) line.parentNode.removeChild(line);
    });
  }
  if (containerEl) _crosshairs.delete(containerEl);
}

// ── SVG x-fraction from mouse ─────────────────────────────────────────────────

function _xFracFromMouse(containerEl, clientX) {
  const svg = containerEl && containerEl.querySelector('svg.linechart');
  if (!svg) return null;
  const rect = svg.getBoundingClientRect();
  if (!rect.width) return null;
  const vb = svg.viewBox && svg.viewBox.baseVal;
  if (!vb || !vb.width) return null;
  const padL = parseFloat(svg.getAttribute('data-pad-l') || '54');
  const padR = parseFloat(svg.getAttribute('data-pad-r') || '24');
  const plotW = vb.width - padL - padR;
  const scale = rect.width / vb.width;
  const pxInSvg = (clientX - rect.left) / scale;
  return (pxInSvg - padL) / plotW;
}

// ── Main attach function ──────────────────────────────────────────────────────
//
// U4.3 dead-state hygiene: de-exported. Confirmed zero external callers
// (grepped renderer/ + tests/) — the only call site is this file's own
// initChartHover() (below), which is what every consumer actually uses.
function attachChartHover(containerEl, opts) {
  // Remove any existing listeners from a previous attach on this element.
  if (_listeners.has(containerEl)) {
    const { move, leave, keydown } = _listeners.get(containerEl);
    containerEl.removeEventListener('mousemove', move);
    containerEl.removeEventListener('mouseleave', leave);
    containerEl.removeEventListener('keydown', keydown);
    _listeners.delete(containerEl);
  }

  const { buckets, series } = opts || {};
  if (!buckets || !buckets.length || !series || !series.length) return;

  _dataMap.set(containerEl, { buckets, series });

  if (!containerEl.hasAttribute('tabindex')) containerEl.setAttribute('tabindex', '0');
  if (!containerEl.getAttribute('aria-label')) {
    containerEl.setAttribute('aria-label', `Interactive chart, ${buckets.length} points, arrow keys to inspect`);
  }

  function move(ev) {
    const prev = _rafIds.get(containerEl);
    if (prev) cancelAnimationFrame(prev);
    const rafId = requestAnimationFrame(() => {
      const frac = _xFracFromMouse(containerEl, ev.clientX);
      if (frac == null) return;
      const idx = nearestBucketIdx(buckets, frac);
      _updateCrosshair(containerEl, buckets[idx].xFrac);
      _showTip(containerEl, idx, ev.clientX, ev.clientY);
    });
    _rafIds.set(containerEl, rafId);
  }

  function leave() {
    const prev = _rafIds.get(containerEl);
    if (prev) cancelAnimationFrame(prev);
    _rafIds.delete(containerEl);
    _hideTip(containerEl);
  }

  function keydown(ev) {
    const data = _dataMap.get(containerEl);
    if (!data) return;
    if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      const current = _bucketState.has(containerEl) ? _bucketState.get(containerEl) : null;
      const next = stepBucket(current, ev.key === 'ArrowLeft' ? 'left' : 'right', data.buckets.length);
      const rect = containerEl.getBoundingClientRect();
      _updateCrosshair(containerEl, data.buckets[next].xFrac);
      _showTip(containerEl, next, rect.left + rect.width / 2, rect.top + rect.height / 2);
    } else if (ev.key === 'Escape') {
      _hideTip(containerEl);
    }
  }

  containerEl.addEventListener('mousemove', move);
  containerEl.addEventListener('mouseleave', leave);
  containerEl.addEventListener('keydown', keydown);
  _listeners.set(containerEl, { move, leave, keydown });
}

// ── Legend dimming ────────────────────────────────────────────────────────────
// Legend rows carry data-chart-legend-idx="N". A document-level pointerover
// (capture) watches for these and dims other series via inline opacity.
// CSS adds the 120ms transition; JS sets the actual opacity values.
// Series paths are counted in order (lineChart emits one ln-path per series).

function _applyLegendDim(chartWrap, seriesIdx) {
  if (!chartWrap) return;
  chartWrap.setAttribute('data-dim-focus', String(seriesIdx));
  chartWrap.classList.add('chart-dim-on');
  const svg = chartWrap.querySelector('svg.linechart');
  if (!svg) return;
  const paths = Array.from(svg.querySelectorAll('.ln-path'));
  paths.forEach((p, i) => {
    p.style.transition = 'opacity 120ms';
    p.style.opacity = i === seriesIdx ? '1' : '0.3';
  });
  const fills = Array.from(svg.querySelectorAll('.ln-fill'));
  fills.forEach((p, i) => {
    p.style.transition = 'opacity 120ms';
    p.style.opacity = i === seriesIdx ? '1' : '0.05';
  });
  _dimmedEl = chartWrap;
}

function _clearLegendDim(chartWrap) {
  if (!chartWrap) return;
  chartWrap.removeAttribute('data-dim-focus');
  chartWrap.classList.remove('chart-dim-on');
  const svg = chartWrap.querySelector('svg.linechart');
  if (svg) {
    svg.querySelectorAll('.ln-path, .ln-fill').forEach((p) => {
      p.style.transition = '';
      p.style.opacity = '';
    });
  }
  if (_dimmedEl === chartWrap) _dimmedEl = null;
}

function _onLegendPointerOver(ev) {
  const chip = ev.target && typeof ev.target.closest === 'function'
    ? ev.target.closest('[data-chart-legend-idx]')
    : null;
  if (!chip) {
    // Not hovering a legend chip — clear any active dim
    if (_dimmedEl) _clearLegendDim(_dimmedEl);
    return;
  }
  const idx = parseInt(chip.getAttribute('data-chart-legend-idx'), 10);
  if (isNaN(idx)) return;
  // Walk up to find the chart container
  const chartWrap = chip.closest('.trend-chart-grid') || chip.closest('.trend-chart-stack') || chip.closest('[data-chart-hover]');
  if (!chartWrap) return;
  if (_dimmedEl && _dimmedEl !== chartWrap) _clearLegendDim(_dimmedEl);
  _applyLegendDim(chartWrap, idx);
}

function _onLegendPointerOut(ev) {
  if (!_dimmedEl) return;
  const to = ev.relatedTarget;
  const stillInLegend = to && typeof to.closest === 'function' && to.closest('[data-chart-legend-idx]');
  if (!stillInLegend) _clearLegendDim(_dimmedEl);
}

// ── Boot ──────────────────────────────────────────────────────────────────────

/**
 * Boot the chart hover system. Idempotent — safe to call multiple times.
 * Wires a MutationObserver on #app to auto-attach hover behaviour after
 * each render for elements carrying data-chart-hover='{"buckets":…}'.
 */
export function initChartHover() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;

  // Legend dimming: document-level pointerover capture (like marker-link.js).
  if (!_legendInit) {
    _legendInit = true;
    document.addEventListener('pointerover', _onLegendPointerOver, true);
    document.addEventListener('pointerout', _onLegendPointerOut, true);
  }

  // 2026-09-27 optimize-16 w2c perf: the shared commit observer hands over the
  // batch; only the ADDED subtrees are scanned (an attached chart that stayed
  // put is already wired — the WeakMap guard below).
  function scan(records) {
    const app = document.getElementById('app');
    if (!app) return;
    const els = records ? addedMatching(records, '[data-chart-hover]') : app.querySelectorAll('[data-chart-hover]');
    els.forEach((el) => {
      if (_listeners.has(el)) return; // already attached this render cycle
      const raw = el.getAttribute('data-chart-hover');
      if (!raw) return;
      let data;
      try { data = JSON.parse(raw); } catch (_e) { return; }
      if (data && Array.isArray(data.buckets) && Array.isArray(data.series)) {
        attachChartHover(el, data);
      }
    });
  }

  const app = document.getElementById('app');
  if (!app) return; // app.js always calls this after #app exists

  onAppCommit((records) => { if (hasChildListChange(records)) scan(records); });
  scan();
}
