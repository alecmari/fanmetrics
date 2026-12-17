// screens/today/spark-end.js — the emphasised endpoint + faint baseline for a
// Today sparkline (optimize-16 · U14, 2026-09-24).
//
// `components/charts-svg.js`'s `sparkArea()` draws the line and its fill and
// nothing else. An Apple widget spark reads from its LAST value — the dot is
// where the eye lands — so this decorates the finished markup with:
//
//   · a dot on the last point of the SOLID (measured) line. When the tail of
//     the series is carried forward (the dashed `sx-line--carried` path), the
//     dot still sits on the last MEASURED point, never on a carried one — the
//     emphasis may not land on a value nobody captured.
//   · one faint hairline at the floor, so a flat series still has a ground.
//
// Pure string work over markup this app generated (numbers only are read back
// out of it). No DOM, no data logic: nothing about WHICH points are drawn
// changes here. Returns the input unchanged when it cannot find a line.

import { escapeHtml } from '../../lib.js';

const SOLID_RE = /<path class="sx-line" d="([^"]*)"[^>]*?stroke="([^"]*)"/;
const SIZE_RE = /<svg width="([\d.]+)" height="([\d.]+)"/;
const COORD_RE = /(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)/g;

/** lastPointOf(d) → [x, y] of the final coordinate in an SVG path, or null. */
export function lastPointOf(d) {
  if (typeof d !== 'string' || !d) return null;
  let m;
  let last = null;
  COORD_RE.lastIndex = 0;
  while ((m = COORD_RE.exec(d)) !== null) last = [Number(m[1]), Number(m[2])];
  if (!last || !Number.isFinite(last[0]) || !Number.isFinite(last[1])) return null;
  return last;
}

/** withEndpoint(sparkHtml) → the same spark with an endpoint dot and a baseline. */
export function withEndpoint(sparkHtml) {
  if (typeof sparkHtml !== 'string' || !sparkHtml) return sparkHtml;
  const line = SOLID_RE.exec(sparkHtml);
  const size = SIZE_RE.exec(sparkHtml);
  if (!line || !size) return sparkHtml;
  const end = lastPointOf(line[1].replace(/&[a-z]+;/g, ' '));
  if (!end) return sparkHtml;
  const w = Number(size[1]);
  const h = Number(size[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h)) return sparkHtml;
  const floor = (h - 0.5).toFixed(1);
  const base = '<line class="wspark-base" x1="0" y1="' + floor + '" x2="' + w.toFixed(1) + '" y2="' + floor + '"/>';
  // The fill is the line's own stroke value, read back from the markup the
  // spark helper already escaped — the dot is the line's colour, not a new one.
  const dot = '<circle class="wspark-end" cx="' + end[0].toFixed(1) + '" cy="' + end[1].toFixed(1)
    + '" r="2.75" fill="' + escapeHtml(line[2].replace(/&quot;/g, '"').replace(/&amp;/g, '&')) + '"/>';
  const at = sparkHtml.indexOf('<svg ');
  const open = sparkHtml.indexOf('>', at);
  const close = sparkHtml.indexOf('</svg>', open);
  if (at < 0 || open < 0 || close < 0) return sparkHtml;
  // Baseline first (under everything), dot last (over the line).
  return sparkHtml.slice(0, open + 1) + base + sparkHtml.slice(open + 1, close) + dot + sparkHtml.slice(close);
}
