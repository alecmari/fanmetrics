// components/chart-grids.js — multi-panel chart layouts (3.7 trends).
//
// Renderer law: vanilla JS/ESM, HTML-string rendering, escapeHtml() every
// interpolated string.  Numbers in SVG geometry via Number(...).toFixed(n).
import { escapeHtml } from '../lib.js';
import { emptyState, thinAxisLabels } from './chart-core.js';
import { lineChart } from './chart-lines.js';

// ─── smallMultiplesGrid (3.7 trends layout) ──────────────────────────────────
// A grid of mini line charts — one panel per series, shared x-window (xFracs
// are pre-computed against the same date window), INDIVIDUAL y-domains. The
// honest replacement for the "19 overlaid indexed lines" failure mode.
//
// panels: [{ seriesId, name, platform?, color, points, xFracs, yMin, yMax,
//            yTicks, yFmt, trailingPartial, lastLabel, lastLabelKind,
//            deltaLabel, deltaPct, deltaTone, dimmed, pointDates }]
// Geometry math (axis bounds, fracs) belongs to the caller (screens/trends/
// hub.js) — this primitive only renders. Calls lineChart directly (no
// registration slot needed now that the dependency direction is one-way:
// chart-grids.js → chart-lines.js) so the mini charts inherit the exact
// line/dash/partial treatment.
export function smallMultiplesGrid({
  panels = [],
  xLabels = [],
  xLabelFracs = [],
  releases = [],
  placements = [],
  eventLine = null,
  panelW = 360,
  panelH = 150,
  ariaLabel = 'Series grid',
} = {}) {
  if (!Array.isArray(panels) || !panels.length) {
    return emptyState({ reason: 'no-data', headline: 'Nothing to chart', sub: 'Add a series to compare.' });
  }
  // Width-aware x-label thinning (live-qa S2 finding): callers compute
  // xLabels for the FULL-width overlay canvas; a ~284px mini plot fits far
  // fewer before ticks collide. ~70px per label matches lineChart's tick
  // typography; first + last always survive (thinAxisLabels contract).
  const plotW = Math.max(60, panelW - 46 - 10); // matches padL/padR below
  const thinned = thinAxisLabels(xLabels, xLabelFracs, Math.max(2, Math.floor(plotW / 70)));
  const cells = panels.map((p) => {
    // Bug 2: a per-panel "Tracking began" dashed marker when this level series
    // had a tracking-start cliff (frac supplied by the caller; no date → not a
    // zoom target). Merged with the shared release/placement marker families.
    const panelMilestones = Number.isFinite(p.cliffFrac)
      ? [{ frac: p.cliffFrac, label: 'Tracking began' }]
      : [];
    const mini = lineChart({
      series: [{
        name: p.name,
        platform: p.platform || undefined,
        color: p.color,
        points: p.points,
        xFracs: p.xFracs,
        sw: 1.8,
        trailingPartial: !!p.trailingPartial,
      }],
      xLabels: thinned.labels,
      xLabelFracs: thinned.fracs,
      yMin: p.yMin,
      yMax: p.yMax,
      yTicks: Array.isArray(p.yTicks) ? p.yTicks : [],
      yFmt: typeof p.yFmt === 'function' ? p.yFmt : (v) => String(v),
      width: panelW,
      height: panelH,
      padL: 46,
      padR: 10,
      padT: 14,
      padB: 22,
      dots: false,
      milestones: panelMilestones,
      releases,
      placements,
      eventLine,
      pointLabels: Array.isArray(p.pointDates) ? p.pointDates : [],
      ariaLabel: `${p.name} over time`,
    });
    const swatch = `<span class="legend-swatch" style="background:${escapeHtml(p.color || 'var(--accent)')}"></span>`;
    const kind = p.lastLabelKind ? `<span class="muted sm csm-kind">${escapeHtml(p.lastLabelKind)}</span>` : '';
    // DISP-5: an absent/null deltaTone renders NEUTRAL (bare `.delta`), not green
    // — the cliff "neutralise" was a no-op while this fell through to `.pos`.
    const deltaCls = p.deltaTone === 'neg' ? 'delta neg' : p.deltaTone === 'pos' ? 'delta pos' : 'delta';
    const delta = p.deltaLabel
      ? `<span class="${deltaCls}">${escapeHtml(p.deltaLabel)}</span>`
      : '';
    // Δ% when present; otherwise the cliff note ("since tracking began") so the
    // absolute Δ is contextualized instead of a dishonest +244,589.7%.
    const pct = p.deltaPct
      ? `<span class="muted sm">(${escapeHtml(p.deltaPct)})</span>`
      : (p.deltaNote ? `<span class="muted sm csm-note">${escapeHtml(p.deltaNote)}</span>` : '');
    // Two-line header (Bug 3c): name on its own line, then value + Δ + note, so
    // nothing clips at typical panel widths.
    return `
    <div class="csm-cell${p.dimmed ? ' csm-dim' : ''}">
      <div class="csm-head">
        ${swatch}
        <span class="csm-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
      </div>
      <div class="csm-stats"><span class="csm-val num">${escapeHtml(p.lastLabel || '')}</span>${kind}${delta}${pct}</div>
      ${mini}
    </div>`;
  }).join('');
  return `<div class="chart-smallmult" role="group" aria-label="${escapeHtml(ariaLabel)}">${cells}</div>`;
}
