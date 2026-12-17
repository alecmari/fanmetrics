// components/window-chip.js — 1.9 Plan D Task 8b: a chart on another window.
//
// Pure: model in, HTML out. A time chart whose window differs from the
// top bar's scope says so in its head ("This chart shows Sep 1 to Nov 16")
// and offers one press back to the scope ("Use last 28 days"). The press is
// data-action="chart-window-reset" with data-chart-id; app.js clears that
// chart's own window (core/scope-state.js clearChartWindow) and re-renders
// the way scope-clear does.
//
// The chip names days only. It never draws a value, so a chart on another
// window keeps its own source and freshness, and a missing value stays a gap.
//
//   windowChip({ chartId, window, scope }) -> string ('' when there is no
//     scope, no readable window, or the window covers the scope's days).
import * as kit from './kit/index.js';
import { escapeHtml } from '../lib.js';
import { fmtDay } from '../lib/passport-format.js';
import { scopeDays, scopeWords } from '../core/scope-state.js';

const _isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);

// "Sep 1 to Nov 16"; a window with no first day reads "up to Nov 16".
function _days(from, to) {
  return from == null ? `up to ${fmtDay(to)}` : `${fmtDay(from)} to ${fmtDay(to)}`;
}

/**
 * windowChip({ chartId, window, scope }) -> string.
 * `window` is the chart's { from, to } (chartWindowFor); `scope` is ctx.scope.
 */
export function windowChip({ chartId, window: win, scope } = {}) {
  const days = scopeDays(scope);
  if (!days) return '';
  if (!win || typeof win !== 'object' || !_isDay(win.to) || !(win.from == null || _isDay(win.from))) return '';
  const from = win.from == null ? null : win.from;
  if (from === days.from && win.to === days.to) return '';
  const id = String(chartId == null ? '' : chartId);
  const words = scopeWords(scope);
  const use = words ? words.toLowerCase() : _days(days.from, days.to);
  return `<div class="win-chip" data-chart-id="${escapeHtml(id)}">`
    + kit.token({ label: `This chart shows ${_days(from, win.to)}` })
    + kit.button({ label: `Use ${use}`, kind: 'quiet', size: 'sm', action: 'chart-window-reset', dataAttrs: { 'chart-id': id } })
    + '</div>';
}
