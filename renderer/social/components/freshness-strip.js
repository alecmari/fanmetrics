// components/freshness-strip.js — the reader Mac's one quiet line at the top of
// data screens (PLAN-SYNC-1.7 §9 / U9, 2026-09-30).
//
//   [dot] Mon 28 Sep, 10:40  As of Alec’s capture · checked 5 min ago  ⓘ
//
// Figure-first: the capture time (manifest as_of, never the download time)
// leads in the numeric face; the words follow. ⓘ lists the per-source times.
// Honest states come from adapters/edition-sync-adapter.js deriveFreshness():
// ok · stale (amber after 8 days) · compat · writer_old · paused · offline ·
// waiting. Hidden (returns '') on a writer Mac and when sync is off.
// Pure: model in, HTML out; every value escaped; no inline handlers.

import { escapeHtml } from '../lib.js';
import { infoTip } from './figure-kit.js';

/** The routes whose screens show the owner's captured data: Today, Content,
 *  Explore (Audience · Ask · Reports) and Music (Releases · Pitching · Playlists). */
export const FRESHNESS_ROUTES = Object.freeze(['today', 'content', 'explore', 'music']);

export function freshnessRouteWants(route) {
  return typeof route === 'string' && FRESHNESS_ROUTES.includes(route);
}

/** renderFreshnessStrip(model) → HTML ('' when the model says hide). */
export function renderFreshnessStrip(model) {
  if (!model || model.show !== true) return '';
  const tone = model.tone === 'warn' || model.tone === 'bad' ? model.tone : 'quiet';
  // The figure leads only where it is the fact the line reports (ok / stale);
  // an error state leads with its words and keeps the time in the tail.
  const figureFirst = (model.state === 'ok') && model.figure;
  const fig = figureFirst ? `<span class="fs-fig n">${escapeHtml(model.figure)}</span>` : '';
  const lead = `<span class="fs-lead">${escapeHtml(model.lead || '')}</span>`;
  const tail = model.tail ? `<span class="fs-sep" aria-hidden="true">·</span><span class="fs-tail">${escapeHtml(model.tail)}</span>` : '';
  const sources = Array.isArray(model.sources) ? model.sources.filter((s) => s && s.label && s.when) : [];
  const tipText = sources.length ? sources.map((s) => `${s.label} ${s.when}`).join(' · ') : '';
  const tip = tipText ? infoTip(tipText, { label: 'Oldest capture per source' }) : '';
  return `<div class="fstrip" role="status" data-state="${escapeHtml(String(model.state || 'ok'))}" data-tone="${tone}"`
    + (tipText ? ` title="${escapeHtml(tipText)}"` : '') + '>'
    + '<span class="fs-dot" aria-hidden="true"></span>'
    + `${fig}${lead}${tail}${tip}</div>`;
}
