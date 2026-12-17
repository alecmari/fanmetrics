// components/chart-cells.js — ranked-delta lists, capability-matrix cells, and
// correlation-matrix cells (PHASE2-PLAN §2.3 / DESIGN-SPEC §4.3 — the analyst
// workspace's ranked-delta mode + bottom-shelf correlation matrix).
//
// KIT ADDITION (Phase 3): no current screen consumes these yet; the tests in
// tests/chart-cells.test.js are their consumers until the `explore` surface
// (DESIGN-SPEC §4.3) lands.
//
// Renderer law: vanilla JS/ESM, HTML-string rendering, escapeHtml() every
// interpolated string. Numbers in SVG/inline-style geometry via
// Number(...).toFixed(n) — never user text in a coordinate/style value.
import { escapeHtml } from '../lib.js';
import { fmtCount, fmtPct } from '../lib/passport-format.js';
import { sparkline } from './chart-lines.js';
import { provenanceBadge } from './provenance-badge.js';

// ─── rankedDelta ──────────────────────────────────────────────────────────
/**
 * rankedDelta({ items, valueFmt }) → HTML string
 *
 * items = [{ label, value, delta, deltaPct, spark? (points array), prov? }]
 *
 * Renders a ranked list with delta arrows (▲/▼ via .up/.down classes, colored
 * with --good/--bad — this codebase has no separate --up/--down tokens),
 * an optional sparkline (reuses chart-lines.js sparkline()), and an optional
 * provenanceBadge. Empty items → emptyState-style empty div (no blank list).
 */
export function rankedDelta({
  items = [],
  valueFmt = (v) => fmtCount(v),
} = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return `<div class="chart-empty" data-empty-reason="no-data" role="status"><p class="t-title">No data yet</p></div>`;
  }

  const rows = items.map((item) => {
    const label = escapeHtml(String(item.label != null ? item.label : ''));
    const value = escapeHtml(valueFmt(item.value));
    const delta = Number(item.delta);
    const hasDelta = Number.isFinite(delta) && delta !== 0;
    const isUp = hasDelta && delta > 0;
    const dirClass = hasDelta ? (isUp ? 'up' : 'down') : '';
    const arrow = hasDelta ? (isUp ? '▲' : '▼') : '';
    const deltaPctStr = Number.isFinite(Number(item.deltaPct))
      ? ` (${escapeHtml(fmtPct(item.deltaPct))})`
      : '';
    const deltaHtml = hasDelta
      ? `<span class="rd-delta ${dirClass}">${arrow} ${escapeHtml(valueFmt(Math.abs(delta)))}${deltaPctStr}</span>`
      : `<span class="rd-delta muted">—</span>`;

    const sparkHtml = Array.isArray(item.spark) && item.spark.length >= 2
      ? `<span class="rd-spark">${sparkline(item.spark, { w: 64, h: 22, ariaHidden: true })}</span>`
      : '';

    const provHtml = item.prov ? provenanceBadge(item.prov, { size: 'sm' }) : '';

    return `<div class="rd-row">`
      + `<span class="rd-label">${label}</span>`
      + sparkHtml
      + `<span class="rd-value">${value}</span>`
      + deltaHtml
      + provHtml
      + `</div>`;
  }).join('');

  return `<div class="rd-list">${rows}</div>`;
}

// ─── capabilityCell ──────────────────────────────────────────────────────
/**
 * capabilityCell({ state, label, detail }) → HTML string
 *
 * state = 'provided' | 'partial' | 'not-provided'
 *
 * `not-provided` renders via the .is-not-provided hatch (05-provenance.css) —
 * a platform that cannot expose a metric is never rendered as a bare zero
 * (DESIGN-SPEC law #2 / §2 capability-matrix rule).
 */
export function capabilityCell({ state = 'not-provided', label = '', detail = '' } = {}) {
  const stateClass = state === 'provided' ? 'is-provided'
    : state === 'partial' ? 'is-partial'
    : 'is-not-provided';
  const labelHtml = label ? `<span class="cap-cell-label">${escapeHtml(String(label))}</span>` : '';
  const detailAttr = detail ? ` title="${escapeHtml(String(detail))}"` : '';
  return `<div class="cap-cell ${stateClass}"${detailAttr}>${labelHtml}</div>`;
}

// ─── correlationCells ──────────────────────────────────────────────────────
/**
 * correlationCells({ rows, cols, cells }) → HTML string
 *
 * cells = [{ r, c, value (-1..1), n, lag? }]
 *
 * Cell tint scales |value| via an inline --corr-strength custom prop (0..1)
 * consumed by CSS. When n < 10, the honesty rule (DESIGN-SPEC §4.3) renders
 * "n<10" guard text INSTEAD of the value — never a misleadingly precise
 * correlation on too few aligned samples.
 */
export function correlationCells({ rows = [], cols = [], cells = [] } = {}) {
  if (!Array.isArray(rows) || !Array.isArray(cols) || rows.length === 0 || cols.length === 0) {
    return `<div class="chart-empty" data-empty-reason="no-data" role="status"><p class="t-title">No data yet</p></div>`;
  }

  const cellMap = new Map();
  (Array.isArray(cells) ? cells : []).forEach((cell) => {
    cellMap.set(`${cell.r}|${cell.c}`, cell);
  });

  const colHeaderHtml = cols.map((c) => `<div class="corr-col-head">${escapeHtml(String(c))}</div>`).join('');

  const bodyHtml = rows.map((r) => {
    const rowCells = cols.map((c) => {
      const cell = cellMap.get(`${r}|${c}`);
      if (!cell) {
        return `<div class="corr-cell corr-cell--empty"></div>`;
      }
      const n = Number(cell.n);
      const insufficientN = Number.isFinite(n) && n < 10;
      const value = Number(cell.value);
      const strength = Number.isFinite(value) ? Math.min(1, Math.abs(value)).toFixed(2) : '0';
      const sign = Number.isFinite(value) && value < 0 ? ' corr-neg' : ' corr-pos';
      const lagHtml = (!insufficientN && Number.isFinite(Number(cell.lag)) && Number(cell.lag) !== 0)
        ? `<span class="corr-lag">lag ${escapeHtml(String(cell.lag))}</span>`
        : '';
      const bodyText = insufficientN
        ? `<span class="corr-guard">n&lt;10</span>`
        : `<span class="corr-value">${escapeHtml(Number.isFinite(value) ? value.toFixed(2) : '—')}</span>${lagHtml}`;
      return `<div class="corr-cell${sign}" style="--corr-strength:${strength}" data-cv="${escapeHtml(String(Number.isFinite(value) ? value.toFixed(2) : ''))}" data-cl="${escapeHtml(`${r} × ${c}`)}">${bodyText}</div>`;
    }).join('');
    return `<div class="corr-row-label">${escapeHtml(String(r))}</div>${rowCells}`;
  }).join('');

  const gridStyle = `grid-template-columns:minmax(80px,auto) repeat(${cols.length}, 1fr)`;
  return `<div class="corr-grid" style="${gridStyle}"><div class="corr-col-head corr-corner"></div>${colHeaderHtml}${bodyHtml}</div>`;
}
