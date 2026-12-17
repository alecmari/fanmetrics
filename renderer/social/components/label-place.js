// components/label-place.js — ONE rule for where a chart label may go.
//
// A chart label (the weekly bars' "+8,851 this week" and "usual +18", the bar
// kit's "avg 4.7") is given an ordered list of candidate spots by the chart
// that draws it. The first spot whose box stays inside the chart's bounds and
// clears every mark it must not cover (bars, "No capture" hatch boxes, labels
// already placed) wins. When none is clear the chart's own fallback rule
// applies: a named candidate, or the one that covers the least.
//
// The same rule runs twice for the weekly bars: once at render time with
// estimated glyph widths (chart-kernel.js), and again in the browser with the
// MEASURED box after chart-fit.js has resized the type to its CSS size — the
// moment a fixed-width gutter can stop being wide enough (QA r18: "≈ +460
// this week" clamped back over the tallest bar and into the hatched box).
// The kernel writes the candidates and the marks onto the svg (data-lp,
// data-lp-avoid, data-lp-bounds) so the second pass needs no chart knowledge.
//
// Pure: no DOM, no imports. Coordinates are SVG user units; y is the text
// BASELINE, as in <text y>.

/** Fraction of a label's line height above / below the baseline. */
const ASCENT = 0.8;
const DESCENT = 0.25;

/**
 * labelRect(cand, w, h) → { x0, y0, x1, y1 } — the box a label of width w and
 * line height h occupies at a candidate { x, y, anchor: start|middle|end }.
 */
export function labelRect(c, w, h) {
  const a = c.anchor === 'end' ? 1 : (c.anchor === 'middle' ? 0.5 : 0);
  const x0 = c.x - w * a;
  return { x0, y0: c.y - h * ASCENT, x1: x0 + w, y1: c.y + h * DESCENT };
}

function _overlap(a, b) {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  return w > 0 && h > 0 ? w * h : 0;
}

function _outside(r, bd) {
  if (!bd) return 0;
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const dx = Math.max(0, bd.x0 - r.x0) + Math.max(0, r.x1 - bd.x1);
  const dy = Math.max(0, bd.y0 - r.y0) + Math.max(0, r.y1 - bd.y1);
  return dx * h + dy * w;
}

/**
 * placeLabel({ cands, w, h, avoid, bounds, gap, fallback }) →
 *   { index, rect, clear } — the chosen candidate.
 *   avoid     [{ x0, y0, x1, y1 }] marks the label must not cover;
 *   bounds    { x0, y0, x1, y1 } the label must stay inside (optional);
 *   gap       clearance kept around the label (default 2);
 *   fallback  'first' (default: the least-covering spot) — what to take when
 *             no candidate is clear.
 * `clear` is false when the fallback was taken.
 */
export function placeLabel({ cands = [], w = 0, h = 12, avoid = [], bounds = null, gap = 2, fallback = 'least' } = {}) {
  let best = -1;
  let bestCost = Infinity;
  for (let i = 0; i < cands.length; i += 1) {
    const r = labelRect(cands[i], w, h);
    const g = { x0: r.x0 - gap, y0: r.y0 - gap, x1: r.x1 + gap, y1: r.y1 + gap };
    let cost = _outside(r, bounds) * 4;
    for (const m of avoid) cost += _overlap(g, m);
    if (cost <= 0) return { index: i, rect: r, clear: true };
    if (cost < bestCost) { bestCost = cost; best = i; }
  }
  if (!cands.length) return { index: -1, rect: null, clear: false };
  const index = fallback === 'first' ? 0 : best;
  return { index, rect: labelRect(cands[index], w, h), clear: false };
}

// ── The wire format on the svg (the kernel writes, chart-fit reads) ─────────
const _n = (v) => Math.round(v * 10) / 10;

/** encodeCands([{x,y,anchor}]) → "x,y,a;…" (a: s|m|e). */
export function encodeCands(cands) {
  return cands.map((c) => `${_n(c.x)},${_n(c.y)},${c.anchor === 'end' ? 'e' : (c.anchor === 'middle' ? 'm' : 's')}`).join(';');
}

export function decodeCands(s) {
  return String(s || '').split(';').filter(Boolean).map((p) => {
    const [x, y, a] = p.split(',');
    return { x: Number(x), y: Number(y), anchor: a === 'e' ? 'end' : (a === 'm' ? 'middle' : 'start') };
  }).filter((c) => Number.isFinite(c.x) && Number.isFinite(c.y));
}

/** encodeRects([{x0,y0,x1,y1}]) → "x0,y0,x1,y1;…". */
export function encodeRects(rects) {
  return rects.map((r) => [r.x0, r.y0, r.x1, r.y1].map(_n).join(',')).join(';');
}

export function decodeRects(s) {
  return String(s || '').split(';').filter(Boolean).map((p) => {
    const [x0, y0, x1, y1] = p.split(',').map(Number);
    return { x0, y0, x1, y1 };
  }).filter((r) => [r.x0, r.y0, r.x1, r.y1].every(Number.isFinite));
}
