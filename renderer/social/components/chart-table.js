// components/chart-table.js — THE ONE "view as table" for the line/spark family.
//
// U3.3 / audit F-08 clause 2: "every chart has a route to its exact values."
// components/charts-svg.js already owns that route for ITS family (exactRecord()
// → `.sx-rec`, emitted unconditionally and pointed at by aria-describedby). The
// chart-lines.js family — sparkline() and lineChart(), which between them paint
// nearly every analytical surface in the app — had no such route at all: the
// numbers existed only inside `.chart-hit` data-* attributes, reachable by hover
// or (since the keyboard readout landed) by arrow-stepping a focused chart. Both
// are transient readouts of ONE point. There was no way to see the series.
//
// This module is that one mechanism, and deliberately ONLY that: a pure string
// function taking the SAME `{ series, xLabels }` shape lineChart() already
// accepts (and the `points` + `labels` pair sparkline() accepts), returning a
// native <details> disclosure wrapping a real <table>.
//
// WHY NATIVE <details> AND NOT A data-action TOGGLE:
//   - No handler, no state key, no re-render. It survives every innerHTML swap
//     because its open/closed state is the element's own, and the screens
//     rebuild their HTML wholesale. A data-action toggle would need a state
//     field per chart and would collapse on every background render.
//   - <summary> is already a button in the AT tree with correct expanded state,
//     keyboard operable, and findable by browser find-in-page (a real reason:
//     find-in-page can reach text inside a closed <details> in Chromium).
//   This mirrors the reasoning screens/explore/evidence.js and
//   screens/connections/card.js already wrote down for their own disclosures —
//   same pattern, not a new one.
//
// CONTRACT: this function is ADDITIVE at every call site. It renders nothing
// into the chart's own SVG and changes no existing output; a caller opts in by
// appending its return value next to the chart. A site that does not call it is
// byte-identical to before.
//
// Renderer law: vanilla JS/ESM, pure string function — no DOM, no fetch.
// escapeHtml() every interpolated value, including the ones that came from a
// caller-supplied valueFmt.
import { escapeHtml } from '../lib.js';
import { fmtCount } from '../lib/passport-format.js';

// A cell with no finite value prints the shared coverage vocabulary's phrase —
// NOT a zero (which would be a fabricated observation) and NOT a bare dash
// (which says nothing about why). Same wording charts-svg.js's exactRecord()
// uses; the literal is duplicated rather than imported because chart-table.js
// deliberately depends on lib.js alone (charts-svg.js is a different, heavier
// chart family and importing it here would drag it into every line-chart
// screen's module graph).
const NOT_CAPTURED = 'Not captured';

/**
 * Normalize the two shapes the line/spark family accepts into one series list.
 *   - lineChart:  [{ name, points, color, … }]
 *   - sparkline:  a bare array of numbers (+ a `name` option)
 */
function _normalizeSeries(series, fallbackName) {
  if (!Array.isArray(series)) return [];
  if (series.length && !Array.isArray(series[0]) && typeof series[0] !== 'object') {
    // A bare array of numbers — sparkline's own `points` argument.
    return [{ name: fallbackName || '', points: series }];
  }
  return series
    .filter((s) => s && Array.isArray(s.points))
    .map((s) => ({ name: s.name == null ? '' : String(s.name), points: s.points }));
}

/**
 * The row label for index `i`, mirroring EXACTLY the rule lineChart() uses when
 * it stamps `data-cl` on a hit target (chart-lines.js :1123-1124):
 *   pointLabels[i], else xLabels[i] when xLabels is parallel to the points,
 *   else nothing.
 * Where that rule yields nothing this prints the 1-based sample ordinal rather
 * than inventing a date the caller never supplied — the row still has to be
 * identifiable, but it must not claim to be a day.
 */
export function chartTableRowLabel(i, n, xLabels, pointLabels) {
  if (Array.isArray(pointLabels) && pointLabels[i] != null && pointLabels[i] !== '') {
    return String(pointLabels[i]);
  }
  if (Array.isArray(xLabels) && xLabels.length === n && xLabels[i] != null && xLabels[i] !== '') {
    return String(xLabels[i]);
  }
  return `#${i + 1}`;
}

/**
 * chartTable(opts) → `<details><summary>View as table</summary><table>…</table></details>`
 *
 * opts:
 *   series      — lineChart's own `series` array, OR a bare number array (spark)
 *   xLabels     — lineChart's `xLabels` / sparkline's `labels`
 *   pointLabels — lineChart's `pointLabels`, when the caller passes them
 *   name        — series name to use when `series` is a bare number array
 *   valueFmt    — same formatter the chart itself was given (tipFmt/valueFmt),
 *                 so the table and the tooltip can never print a value
 *                 differently. Default matches the chart primitives' default.
 *   summary     — the disclosure's label (default "View as table")
 *   caption     — optional <caption>; when omitted no caption element is emitted
 *   rowHead     — the corner header for the label column (default "Date")
 *   id          — optional id on the <table>, for aria-describedby wiring
 *   open        — render the disclosure already expanded (default false)
 *
 * Returns '' when there is nothing real to tabulate (no series, or no series
 * with a point) — an honest omission rather than an empty disclosure that
 * promises numbers it does not have.
 */
export function chartTable({
  series = [],
  xLabels = [],
  pointLabels = [],
  labels = null,          // sparkline spells `xLabels` this way; accepted as an alias
  name = '',
  valueFmt = (v) => fmtCount(v),
  summary = 'View as table',
  caption = '',
  rowHead = 'Date',
  id = null,
  open = false,
} = {}) {
  const rows = _normalizeSeries(series, name);
  const xs = (Array.isArray(labels) && labels.length) ? labels : xLabels;
  const n = rows.reduce((m, s) => Math.max(m, s.points.length), 0);
  if (!rows.length || n === 0) return '';

  const fmt = typeof valueFmt === 'function' ? valueFmt : (v) => String(v);
  const cell = (v) => {
    if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) {
      return `<td>${escapeHtml(NOT_CAPTURED)}</td>`;
    }
    // valueFmt is caller-supplied and may return anything — escape its output.
    return `<td>${escapeHtml(String(fmt(Number(v))))}</td>`;
  };

  const head = `<tr><th scope="col">${escapeHtml(String(rowHead))}</th>`
    + rows.map((s) => `<th scope="col">${escapeHtml(s.name)}</th>`).join('')
    + '</tr>';

  let body = '';
  for (let i = 0; i < n; i += 1) {
    body += `<tr><th scope="row">${escapeHtml(chartTableRowLabel(i, n, xs, pointLabels))}</th>`
      + rows.map((s) => cell(s.points[i])).join('')
      + '</tr>';
  }

  const capEl = caption ? `<caption>${escapeHtml(String(caption))}</caption>` : '';
  const idAttr = id ? ` id="${escapeHtml(String(id))}"` : '';

  /* SCROLL KEEP (scroll-reset census 2026-08-24): keyed by the table's own
     id so multiple open disclosures never share one snapshot slot; a table
     with no id gets no attribute rather than a colliding one. */
  const preserveAttr = id ? ` data-scroll-preserve="chart-table-${escapeHtml(String(id))}"` : '';
  return `<details class="chart-table"${open ? ' open' : ''}>`
    + `<summary class="chart-table-sum">${escapeHtml(String(summary))}</summary>`
    + `<div class="chart-table-scroll"${preserveAttr}>`
    + `<table class="chart-table-t"${idAttr}>${capEl}`
    + `<thead>${head}</thead><tbody>${body}</tbody></table>`
    + '</div></details>';
}
