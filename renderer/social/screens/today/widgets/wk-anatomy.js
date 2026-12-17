// screens/today/widgets/wk-anatomy.js — 2026-09-27 optimize-16 widgets.
//
// THE ONE ANATOMY the three new kinds (Streams, Release, Posts) share, at the
// three designed sizes S = 1x1, M = 2x1, L = 2x2 (mock NOTES.md "Widgets"):
//
//   window line   who and which window ("Elias Thorne · 7 days to Sep 20")
//   hero          one figure, tabular, ≈ when rounded
//   supporting    one line (the usual in words, or a date)
//   spark         optional weekly-change bars (chart-kernel weeklyChange +
//                 renderWeeklySpark, the documented API), M and L only
//   list          L only: up to 5–6 rows
//
// The card head (glyph + title) is the board's own; this module draws the
// body. Every string passes through escapeHtml here, once.

import { escapeHtml } from '../../../lib.js';
import { emptyState } from '../../../components/kit/index.js';
import { weeklyChange, renderWeeklySpark, weeklyUsualWords } from '../../../components/chart-kernel.js';

export const KIND_SIZES = Object.freeze(['1x1', '2x1', '2x2']);

/** sizeLetter('2x1') → 'M'. */
export function sizeLetter(size) {
  return size === '1x1' ? 'S' : size === '2x2' ? 'L' : 'M';
}

/**
 * weeklyModel(points, opts) → the kernel's weekly-change model or null.
 * `points` are cumulative-shaped `[{ date, value }]`.
 */
export function weeklyModel(points, opts = {}) {
  if (!Array.isArray(points) || points.length < 2) return null;
  try {
    const m = weeklyChange(points, { metricKind: 'cumulative', weeks: 12, ...opts });
    return m && m.ok ? m : null;
  } catch (_) { return null; }
}

/** usualWords(model, platform) → "a usual week is about 5,800" or null. */
export function usualWords(model, platform) {
  if (!model) return null;
  try { return weeklyUsualWords(model, { platform }) || null; } catch (_) { return null; }
}

/** sparkHTML(model, { width, height }) → the bars, or '' (never a fabricated bar). */
export function sparkHTML(model, { width = 132, height = 56 } = {}) {
  if (!model || !Array.isArray(model.bars) || model.bars.length < 2) return '';
  let svg = '';
  try { svg = renderWeeklySpark(model, { width, height }); } catch (_) { svg = ''; }
  return svg ? '<div class="wk-spark">' + svg + '</div>' : '';
}

/**
 * bodyHTML({ size, win, hero, heroUnit, sup, spark, list, media }) — the body.
 *   hero      already-formatted figure text (≈ included by the caller)
 *   heroMark  optional trusted markup right after the hero (the corrected pencil)
 *   heroUnit  optional small unit after the hero ("days", "views")
 *   spark     HTML from sparkHTML (dropped at S)
 *   list      [{ lead, label, value, sub }] (L only)
 *   media     optional pre-escaped HTML (cover / thumbs) for M/L
 */
export function bodyHTML({ size, win, winTitle = '', hero, heroMark = '', heroUnit, sup, spark = '', list = null, media = '' }) {
  const s = sizeLetter(size);
  const heroBlock = '<div class="wk-main">'
    + '<div class="wk-hero">' + escapeHtml(hero == null ? '' : String(hero)) + heroMark
    + (heroUnit ? '<small>' + escapeHtml(heroUnit) + '</small>' : '') + '</div>'
    + (sup ? '<div class="wk-sup" title="' + escapeHtml(sup) + '">' + escapeHtml(sup) + '</div>' : '')
    + '</div>';
  const winLine = win ? '<div class="wk-win" title="' + escapeHtml(winTitle || win) + '">' + escapeHtml(win) + '</div>' : '';
  if (s === 'S') {
    return '<div class="wk wk--S">' + winLine + heroBlock + '</div>';
  }
  const side = (media || spark) ? '<div class="wk-side">' + media + spark + '</div>' : '';
  const top = '<div class="wk-top">' + heroBlock + side + '</div>';
  if (s === 'M') return '<div class="wk wk--M">' + winLine + top + '</div>';
  const rows = Array.isArray(list) && list.length
    ? '<ol class="wk-list">' + list.map((r) => '<li>'
      + (r.lead ? '<span class="wk-lead">' + r.lead + '</span>' : '')
      + '<span class="wk-lbl">' + escapeHtml(r.label || '')
      + (r.sub ? '<span class="wk-lsub">' + escapeHtml(r.sub) + '</span>' : '') + '</span>'
      + '<span class="wk-val">' + escapeHtml(r.value == null ? '' : String(r.value)) + '</span>'
      + '</li>').join('') + '</ol>'
    : '';
  return '<div class="wk wk--L">' + winLine + top + rows + '</div>';
}

/** emptyHTML(size, win, line) — one honest sentence, drawn by the kit's empty state. */
export function emptyHTML(size, win, line) {
  return '<div class="wk wk--' + sizeLetter(size) + ' wk--empty">'
    + (win ? '<div class="wk-win">' + escapeHtml(win) + '</div>' : '')
    + emptyState({ line }) + '</div>';
}
