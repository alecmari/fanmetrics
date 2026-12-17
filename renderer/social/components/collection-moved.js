// components/collection-moved.js — the ONE place the "where do sweeps run"
// copy lives (1.5.4 item 154-1; rewritten for 1.8.4 collector mode).
//
// Owner ruling 2026-11-20: scheduled social sweeps run on exactly ONE Mac per
// team, the "collector" (Settings › Connections & keys › Collector Mac, and the
// server's writer designation; electron/collection-switch.js). On every other
// Mac the backend refuses automated scrape and post-refresh requests.
// Owner-driven For-Artists capture is deliberately separate and remains
// available through the capture window on every Mac.
//
// Two cases, two sentences:
//   · NOT the collector — automated controls render disabled, with
//     COLLECTION_MOVED_COPY beside them, and their handlers early-return
//     ("Sweeps run on the team's collector Mac").
//   · the collector — controls are live; COLLECTOR_HERE_COPY says so where the
//     schedule is described.
// The renderer's job is to be honest BEFORE the user clicks — a button that
// opens a toast saying "no" is a dead control.
//
// The copy is a static first-party literal, so escaping it is a no-op today.
// It goes through escapeHtml anyway: the sweep in tests/renderer-social-xss.js
// holds every HTML-emitting module to the same rule, and a module that emits
// markup without an escaping helper is one edit away from being wrong. Anything
// a CALLER interpolates around this note is still that caller's responsibility.

import { escapeHtml } from '../lib.js';

/** Short form — button titles, aria labels, tooltips (a Mac that is not the collector). */
export const COLLECTION_MOVED_LABEL = 'Sweeps run on the team’s collector Mac';

/**
 * Sentence form — the visible note under a disabled control on a Mac that is
 * not the collector. Says where sweeps run AND what this Mac still does, so
 * the screen does not read as broken (and does not raise an alarm).
 */
export const COLLECTION_MOVED_COPY =
  'Sweeps run on the team’s collector Mac. For-Artists captures you start '
  + 'still work on this Mac.';

/** The collector Mac's own sentence. */
export const COLLECTOR_HERE_COPY =
  'This Mac is the team’s collector: scheduled sweeps run here, one artist at a time.';

/**
 * The inline note rendered beside (or beneath) a disabled capture control.
 * Class names only — every color comes from the theme.
 * @returns {string} HTML
 */
export function collectionMovedNote() {
  return `<p class="muted sm collection-moved-note">${escapeHtml(COLLECTION_MOVED_COPY)}</p>`;
}

/**
 * The right sentence for this Mac: the collector's own, or "sweeps run on the
 * team's collector Mac".
 * @param {object} ctx
 * @returns {string} plain text
 */
export function collectionRoleCopy(ctx) {
  return automatedScrapingEnabledFrom(ctx) ? COLLECTOR_HERE_COPY : COLLECTION_MOVED_COPY;
}

/**
 * Is automated scraping enabled, given a ctx?
 *
 * Views get `ctx.automatedScrapingEnabled` (buildCtx threads it). HANDLERS run with
 * `ctx === state`, which buildCtx never touched — there the same fact lives on
 * `state.buildIdentity.automatedScrapingEnabled`. Both are read here so a handler and
 * its view can never disagree about whether a button should have worked.
 *
 * Fails CLOSED: an absent or unreadable answer means disabled, so a renderer
 * that could not learn the flag refuses rather than firing a request the
 * backend will reject.
 * @param {object} ctx
 * @returns {boolean}
 */
export function automatedScrapingEnabledFrom(ctx) {
  if (!ctx || typeof ctx !== 'object') return false;
  if (ctx.automatedScrapingEnabled === true) return true;
  return !!(ctx.buildIdentity && ctx.buildIdentity.automatedScrapingEnabled === true);
}

/**
 * Manual capture is owner-initiated and available on desktop by default. An
 * explicit false leaves a future unsupported build able to render honestly;
 * absent boot identity must not hide a capture window this desktop supports.
 * @param {object} ctx
 * @returns {boolean}
 */
export function manualCaptureWindowAvailableFrom(ctx) {
  if (!ctx || typeof ctx !== 'object') return true;
  if (ctx.manualCaptureWindowAvailable === false) return false;
  return !(ctx.buildIdentity && ctx.buildIdentity.manualCaptureWindowAvailable === false);
}

/**
 * Attributes to splice into an automated-scraping control that must render
 * dead-but-honest. Returns '' when scraping is enabled, so call sites read as a single
 * unconditional interpolation rather than a branch per button.
 * @param {boolean} automatedScrapingEnabled
 * @returns {string}
 */
export function automatedScrapingDisabledAttrs(automatedScrapingEnabled) {
  if (automatedScrapingEnabled) return '';
  return ` disabled aria-disabled="true" title="${escapeHtml(COLLECTION_MOVED_LABEL)}"`;
}

/** @param {boolean} manualCaptureWindowAvailable @returns {string} HTML attributes */
export function manualCaptureWindowDisabledAttrs(manualCaptureWindowAvailable) {
  if (manualCaptureWindowAvailable) return '';
  return ' disabled aria-disabled="true" title="Capture window is unavailable in this build"';
}
