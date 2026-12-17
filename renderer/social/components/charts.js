// components/charts.js — PURE RE-EXPORT SHIM (byte-compatible import surface).
//
// This module used to hold the sparkline/lineChart/niceAxis implementations
// directly. The chart engine is now layered across:
//   chart-core.js   — shared primitives, zero cross-imports (niceAxis,
//                      niceAxisRange, platformStroke, hitAttrs, hit/marker
//                      index math, geoRamp/geoRampByRank, chartKey, emptyState,
//                      legend/chartShell/loadingSkeleton/errorState)
//   chart-lines.js  — sparkline, sparkBaseline, lineChart, areaChart
//   chart-bars.js   — barChart, hBarChart, stackedBar, donut, funnel
//   chart-grids.js  — smallMultiplesGrid
//
// charts.js and charts-extra.js both re-export the FULL merged surface so
// every existing importer (17 files + every chart-*.test.js) keeps working
// unmodified, importing from whichever of the two paths it already used.
//
// CONTRACT (AUDIT §C): sparkline, lineChart, niceAxis, platformStroke keep their
// exact signatures, option keys, and return semantics. 19 call sites must work
// byte-compatibly.
export {
  emptyState,
  niceAxis,
  niceAxisRange,
  axisFor,
  niceStep,
  platformStroke,
  hitAttrs,
  hitTarget,
  MAX_HITS,
  MARKER_DENSE_CAP,
  _hitIndices,
  _markerIndices,
  chartKey,
  geoRamp,
  geoRampByRank,
  legend,
  chartShell,
  loadingSkeleton,
  errorState,
} from './chart-core.js';

export {
  sparkline,
  sparkBaseline,
  lineChart,
  areaChart,
  disambiguateSeries,
} from './chart-lines.js';

export {
  barChart,
  hBarChart,
  stackedBar,
  donut,
  funnel,
} from './chart-bars.js';

export { smallMultiplesGrid } from './chart-grids.js';

// KIT ADDITIONS (Phase 3, PHASE2-PLAN §2.3 / D-2.2-3): new chart primitives for
// the timeline/explore surfaces — provenance glyphs/badge and the
// ranked-delta/capability/correlation cell family. No current screen consumes
// these yet; tests are their consumers. Purely additive — nothing above moved.
export { rankedDelta, capabilityCell, correlationCells } from './chart-cells.js';
export { provenanceBadge } from './provenance-badge.js';

// THE TRACE (chart-trace.js) — the shared evidence layer every full time-series
// surface is required to adopt (GROUND-TRUTH-DIGEST §2.12):
//   captureCadenceRail  — the Capture Cadence Rail (mandatory on full
//                          time-series views, on-demand on cards)
//   honestGapBands       — the Honest Gap hatch + mono reason (never interpolate
//   deriveGapSpans          across a gap); deriveGapSpans turns a series' OWN
//                          nulls / measured:false run into gap spans
//   todayFrac            — ONE SPINE today marker; null outside the window, so
//   todayMarkerSvg          a historical range never grows a fake "today" line
//   spineAttrs           — groups the metric chart + event lanes + cadence rail
//                          so chart-hover.js paints ONE crosshair across them
//   movementStatement    — the 4-part, inseparable Movement statement
//   formatMovement          (exact value · signed abs · signed % · interval)
//   evidenceLine         — the one provenance/inspect door per chart or metric
//   cadenceUnknownNote   — the explained ABSENCE of a rail, for a series that
//                          genuinely carries no capture timestamps
export {
  captureCadenceRail,
  cadenceUnknownNote,
  honestGapBands,
  deriveGapSpans,
  todayFrac,
  todayMarkerSvg,
  movementStatement,
  formatMovement,
  evidenceLine,
  spineAttrs,
  GAP_HATCH_SIZE,
  GAP_HATCH_ANGLE,
} from './chart-trace.js';

// U15 (2026-09-24 optimize-16) — charts that answer questions. lineChart takes
// `dates` / `xDomain` (linked hover + date placement), `events` (x-axis event
// markers) and `target` (goal pace line); these are the pure helpers behind
// them, plus the linked-hover bus for surfaces that draw their own date axis.
export { paceStatus, resolveTarget, layoutEvents, eventMarkersSvg, EVENT_KINDS } from './chart-events.js';
export {
  subscribeLinkedHover, publishLinkedHover, clearLinkedHover, currentLinkedHover, pickLinkedColumn,
} from './chart-link.js';
export { dateAxis, isoDay, medianStepDays } from './chart-dates.js';

// _registerLineChart: DEPRECATED no-op. The pre-refactor engine wired
// areaChart/smallMultiplesGrid to lineChart via a runtime registration slot
// to break a circular import (charts.js ⇄ charts-extra.js). The layered
// modules have a clean one-way dependency graph (chart-lines.js and
// chart-grids.js both import lineChart directly from chart-lines.js), so the
// slot is no longer needed. Kept as an inert export only in case any external
// caller still imports the symbol.
export function _registerLineChart() {}
