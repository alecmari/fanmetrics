// components/chart-fit.js — THE CHART TYPE IS NOT PART OF THE PLOT.
//
// L02 / B154 / B218 (DESIGN-STANDARD §4 "hierarchy is a matched set — size +
// weight + leading + tracking move together as scale steps from the token
// ladder"; §8 "a chart without a sentence is unfinished ... chart chrome must
// not dominate").
//
// EVERY chart in this app is a fixed-viewBox SVG stretched to whatever width
// its container happens to be. That is correct for the GEOMETRY — a plot should
// use the room it is given — and wrong for the TYPE, because SVG scales glyphs
// with everything else. Measured live on the seeded profile at 1440×900:
//
//   Content · comment volume   viewBox 760 → box 1360   scale 1.789
//        declared 11px axis type painted at 19.7px — louder than the section's
//        own Fraunces heading, and the loudest type in the whole Comments pill
//   Music · release dossier    viewBox 760 → box  536   scale 0.705
//        declared 11px axis type painted at 7.8px, and the cadence axis's 7.5px
//        painted at 5.3px — the smallest type anywhere in the product
//
// So the SAME declared step renders across a 3.7× range depending only on how
// wide the card happens to be. There is no type ladder under that; the ladder
// is decided by layout accident.
//
// This module removes the accident. After every render it measures each chart's
// actual scale and rewrites its text nodes' font-size in USER UNITS so that
// declared × scale lands back on declared: 11px declared paints at 11px on a
// 1360px-wide plot and on a 536px-wide one. Nothing else about the chart moves.
//
// Two consequences it also owns, because they are caused by the fix:
//   · x-axis labels that used to shrink into the box no longer do, so the
//     de-collision that lineChart estimates at render time (in viewBox units,
//     assuming 1:1) is re-run here against MEASURED boxes and the interior
//     labels that no longer fit are dropped. First and last always survive —
//     an axis must keep its endpoints (§8 "intuitive intervals").
//   · a compensated label can now be wide enough to run off the viewBox edge,
//     so each one is clamped back inside it.
//
// Renderer law: no Node, no fetch, delegated boot like chart-anim.js /
// chart-hover.js. Idempotent.

// 2026-09-27 optimize-16 w2c perf — READ ALL, THEN WRITE ALL; FIT ONLY WHAT
// MOVED. The old pass ran after ANY #app mutation over EVERY chart, and inside
// each chart interleaved a font-size write with a getBBox read per label and a
// getBoundingClientRect per x label — one forced layout per text node. Now:
//   · a chart is fitted when it APPEARS (the shared commit observer's added
//     nodes) and when ITS OWN box changes size (one ResizeObserver, which
//     hands over the width without a layout read) — never because some other
//     part of the page re-rendered;
//   · a batch of charts is fitted in four phases — read (base sizes), write
//     (font sizes, labels unhidden), read (every label's getBBox: ONE layout),
//     write (clamps and label thinning, computed in user units) — so N charts
//     cost two style/layout flushes, not one per text node.
// The output (font sizes, clamped x, which labels hide) is the same rule as
// before; thinning now measures in user units × scale instead of client rects,
// which is the same geometry without a second flush.

import { onAppCommit, hasChildListChange, addedMatching } from '../core/commit-hook.js';
import { placeLabel, decodeCands, decodeRects } from './label-place.js';

const FIT_SELECTOR = 'svg[data-chart-fit]';
const BASE_ATTR = 'data-cfit-b';   // this text node's declared size, in CSS px
const NEUTRAL = 0.02;              // |scale − 1| below this is not worth touching
const LABEL_GAP = 6;               // min gap between adjacent x labels, CSS px

let _inited = false;
let _ro = null;
const _observed = typeof WeakSet === 'function' ? new WeakSet() : null;

function _vb(svg) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  return vb && vb.width ? vb : null;
}

function _scaleOf(svg, width) {
  const vb = _vb(svg);
  if (!vb) return null;
  const w = Number.isFinite(width) ? width : svg.getBoundingClientRect().width;
  if (!w) return null;
  return w / vb.width;
}

/** Declared size (CSS px) of a text node: the cached attr, else computed. READ ONLY. */
function _readBase(el) {
  const cached = el.getAttribute(BASE_ATTR);
  if (cached != null) return { v: parseFloat(cached), fresh: false };
  // Read BEFORE any inline override exists on this node — a freshly rendered
  // text node has none, and a node we already touched carries the attribute.
  const fs = parseFloat(window.getComputedStyle(el).fontSize);
  if (!Number.isFinite(fs) || fs <= 0) return null;
  return { v: fs, fresh: true };
}

/** The x labels: text drawn BELOW the plot floor (padT + plotH) — geometric. */
function _xLabelFloor(svg, vb) {
  const padT = parseFloat(svg.getAttribute('data-pad-t'));
  const padB = parseFloat(svg.getAttribute('data-pad-b'));
  if (!Number.isFinite(padT) || !Number.isFinite(padB)) return null;
  return vb.y + vb.height - padB;
}

function _baseX(el) {
  const saved = el.getAttribute('data-cfit-x');
  return saved != null ? parseFloat(saved) : parseFloat(el.getAttribute('x'));
}

/**
 * Fit a batch of charts. `widths` (optional Map svg → content width) comes
 * from the ResizeObserver, so no rect is read for those.
 */
function fitBatch(svgs, widths) {
  // ── Phase A · read: scale, text nodes, declared sizes ────────────────────
  const jobs = [];
  for (const svg of svgs) {
    if (!svg || svg.isConnected === false) continue;
    const vb = _vb(svg);
    if (!vb) continue;
    const scale = _scaleOf(svg, widths ? widths.get(svg) : undefined);
    if (!scale || !Number.isFinite(scale)) continue;
    const texts = Array.from(svg.querySelectorAll('text'));
    if (!texts.length) continue;
    const bases = texts.map(_readBase);
    jobs.push({ svg, vb, scale, texts, bases, neutral: Math.abs(scale - 1) < NEUTRAL, floor: _xLabelFloor(svg, vb) });
  }
  if (!jobs.length) return;

  // ── Phase B · write: font sizes, base attrs, labels back to measurable ───
  for (const j of jobs) {
    j.texts.forEach((t, i) => {
      const b = j.bases[i];
      if (!b) return;
      if (b.fresh) t.setAttribute(BASE_ATTR, String(b.v));
      t.style.fontSize = j.neutral ? '' : `${(b.v / j.scale).toFixed(2)}px`;
    });
    // Placed labels (data-lp, see label-place.js) are measured visible.
    for (const t of j.texts) if (t.hasAttribute('data-lp') && t.style.display) t.style.display = '';
    if (j.floor != null) {
      j.labels = j.texts.filter((t) => { const y = parseFloat(t.getAttribute('y')); return Number.isFinite(y) && y > j.floor; });
      for (const l of j.labels) if (l.style.display) l.style.display = '';
    }
  }

  // ── Phase C · read: every text's box, in user units (one layout) ─────────
  for (const j of jobs) {
    j.boxes = j.texts.map((t) => { try { return t.getBBox(); } catch (_e) { return null; } });
  }

  // ── Phase D · write: clamp inside the viewBox, thin the x labels ─────────
  for (const j of jobs) {
    const { vb } = j;
    const dxOf = new Map();
    if (!j.neutral) {
      j.texts.forEach((el, i) => {
        const box = j.boxes[i];
        if (!box || !box.width || el.hasAttribute('data-lp')) return;
        const left = vb.x + 1;
        const right = vb.x + vb.width - 1;
        let dx = 0;
        if (box.x + box.width > right) dx = right - (box.x + box.width);
        if (box.x + dx < left) dx = left - box.x;
        if (Math.abs(dx) < 0.5) { el.removeAttribute('data-cfit-dx'); return; }
        const baseX = _baseX(el);
        if (!Number.isFinite(baseX)) return;
        // getBBox reported the box at the CURRENT x; the clamp is relative to it.
        const curX = parseFloat(el.getAttribute('x'));
        const shift = Number.isFinite(curX) ? curX - baseX : 0;
        const total = shift + dx;
        el.setAttribute('data-cfit-x', String(baseX));
        el.setAttribute('x', String((baseX + total).toFixed(1)));
        dxOf.set(el, dx);
      });
    }
    _placeLabels(j);
    if (j.labels) {
      const idx = new Map(j.texts.map((t, i) => [t, i]));
      const labels = [];
      for (const t of j.labels) {
        const box = j.boxes[idx.get(t)];
        if (!box) continue;
        const dx = dxOf.get(t) || 0;
        labels.push({ el: t, left: (box.x + dx) * j.scale, right: (box.x + dx + box.width) * j.scale });
      }
      if (labels.length < 3) continue;
      labels.sort((a, b) => a.left - b.left);
      const last = labels[labels.length - 1];
      const kept = [labels[0]];
      for (let i = 1; i < labels.length - 1; i += 1) {
        const c = labels[i];
        if (c.left - kept[kept.length - 1].right >= LABEL_GAP) kept.push(c);
        else c.el.style.display = 'none';
      }
      // The endpoint always survives; anything it collides with gives way.
      while (kept.length > 1 && last.left - kept[kept.length - 1].right < LABEL_GAP) {
        kept.pop().el.style.display = 'none';
      }
    }
  }
}

/**
 * QA r18: a label that names its candidate spots (data-lp, written by the
 * weekly bars) is placed again here with its MEASURED box — the type is now
 * at its CSS size, so a gutter sized for 1:1 type may no longer hold it. The
 * first clear spot wins (inside data-lp-bounds, off every data-lp-avoid mark
 * and every label placed before it); an optional label (data-lp-opt) with no
 * clear spot is hidden, any other takes the least-covering spot. Writes only.
 */
function _placeLabels(j) {
  const svg = j.svg;
  if (!svg.hasAttribute('data-lp-avoid')) return;
  const avoid = decodeRects(svg.getAttribute('data-lp-avoid'));
  const bounds = decodeRects(svg.getAttribute('data-lp-bounds'))[0] || null;
  const placed = [];
  j.texts.forEach((el, i) => {
    if (!el.hasAttribute('data-lp')) return;
    const box = j.boxes[i];
    const cands = decodeCands(el.getAttribute('data-lp'));
    if (!box || !box.width || !cands.length) return;
    const pick = placeLabel({ cands, w: box.width, h: box.height, avoid: avoid.concat(placed), bounds, gap: 3 });
    const c = cands[pick.index];
    el.setAttribute('x', String(c.x));
    el.setAttribute('y', String(c.y));
    if (c.anchor === 'start') el.removeAttribute('text-anchor');
    else el.setAttribute('text-anchor', c.anchor);
    el.removeAttribute('data-cfit-x');
    if (el.hasAttribute('data-lp-opt') && !pick.clear) { el.style.display = 'none'; return; }
    el.style.display = '';
    placed.push(pick.rect);
  });
}

/** Fit one chart now (public; the same batch engine). */
export function fitChart(svg) { fitBatch([svg]); }

function observe(svgs) {
  if (!_ro) { fitBatch(svgs); return; }
  // The first observation of a target is delivered at once (after layout,
  // before paint) and carries its width — that IS the first fit.
  for (const svg of svgs) {
    if (_observed && _observed.has(svg)) continue;
    _ro.observe(svg);
    if (_observed) _observed.add(svg);
  }
}

function unobserveRemoved(records) {
  if (!_ro) return;
  for (const r of records) {
    if (r.type !== 'childList' || !r.removedNodes) continue;
    for (const n of r.removedNodes) {
      if (!n || n.nodeType !== 1) continue;
      const gone = [];
      if (typeof n.matches === 'function' && n.matches(FIT_SELECTOR)) gone.push(n);
      if (typeof n.querySelectorAll === 'function') gone.push(...n.querySelectorAll(FIT_SELECTOR));
      for (const svg of gone) {
        if (svg.isConnected) continue; // moved, not removed (an island)
        _ro.unobserve(svg);
        if (_observed) _observed.delete(svg);
      }
    }
  }
}

/** Boot once at app start (idempotent), the chart-anim.js/chart-hover.js way. */
export function initChartFit() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  const app = document.getElementById('app');
  if (!app) return;
  if (typeof ResizeObserver === 'function') {
    _ro = new ResizeObserver((entries) => {
      const widths = new Map();
      for (const e of entries) {
        const box = e.contentBoxSize && e.contentBoxSize[0];
        const w = box ? box.inlineSize : (e.contentRect && e.contentRect.width);
        if (w > 0) widths.set(e.target, w);
      }
      if (widths.size) fitBatch(Array.from(widths.keys()), widths);
    });
  }
  onAppCommit((records) => {
    if (!hasChildListChange(records)) return;
    unobserveRemoved(records);
    const added = addedMatching(records, FIT_SELECTOR);
    if (added.length) observe(added);
  });
  observe(Array.from(app.querySelectorAll(FIT_SELECTOR)));
}
