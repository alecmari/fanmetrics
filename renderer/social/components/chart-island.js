// components/chart-island.js — the 'chart' island kind (W-MOTION M5,
// RENDER-ARCH-DECISION.md T-ISL-3, MOTION-SPEC.md D4).
//
// Registers itself with core/islands.js AT IMPORT TIME (module-level side
// effect — the SAME self-registration pattern components/counter-island.js
// (T-ISL-2) established: importing this module IS the registration, no app.js
// boot-call edit needed. The two bracket calls in app.js's render()
// (harvestIslands/adoptIslands) already exist and are the only sanctioned
// edits per LAWS-AUDIT B22; this unit needs neither a new bracket nor a new
// init() call).
//
// WHAT THIS BUYS OVER THE EXISTING chart-anim.js MECHANISM:
//   chart-anim.js already suppresses draw-in replay via a MutationObserver +
//   first-appearance key-set (_prevKeys) — that mechanism stays, is untouched,
//   and keeps protecting every OTHER (non-island) chart on the app. But it
//   works by toggling a CSS class on the freshly-PARSED node after every
//   innerHTML swap — the SVG itself is still destroyed and re-parsed on every
//   render, "settled" or not. A chart wrapped as an island instead gets a
//   REAL node-identity guarantee: on an unchanged data-chart-key, the exact
//   same live <svg> element survives the swap (no re-parse at all — a perf
//   win on an expensive inline SVG), and CSS animation replay is impossible
//   by construction (the node was never removed-and-reinserted-fresh), not
//   merely suppressed by a class toggle after the fact.
//
// THE DOUBLE GATE (MOTION-SPEC D4, both required for a stroke to animate):
//   1. Route gate — the CSS draw-in rule is written
//      `[data-nav="fresh"] .chart-draw { … }` (10-charts.css). A data-tick
//      re-render stamps data-nav="same" on .view-wrap, so even a
//      first-appearance island chart cannot draw in on a same-route tick.
//   2. Chart-key gate — this module's hash IS the chart's existing
//      data-chart-key (chartIslandAttrs's `chartKey` param). A hash match
//      (same key as before) re-adopts the OLD live <svg> untouched — no
//      animation, no re-parse. A hash mismatch (key changed — real new data,
//      e.g. navigating to a different release) lets the freshly-rendered
//      node win, and it is that fresh node's class list (.chart-draw vs
//      .chart-settled, still decided by chart-anim.js's OWN key tracking)
//      that determines whether it draws in.
//   Both gates must independently agree for a redraw to be visible; flipping
//   the owner toggle ON cannot resurrect the per-tick replay bug because gate
//   1 alone already blocks it on every data-only re-render.
//
// OWNER TOGGLE (MOTION-SPEC D4 / LAWS-AUDIT B10-override-later):
//   profile.motion.chartDrawIn (boolean, default FALSE — see profile.js). The
//   chart-BUILDING call site (screens/music/release/view.js's renderChart)
//   reads this flag and only emits data-chart-anim="draw" when it is true;
//   when false (the shipped default), it emits data-chart-anim="off" and the
//   chart renders at full extent instantly — BYTE-IDENTICAL to the pre-M5
//   markup modulo the added data-island-* attributes (which carry no visual
//   effect on their own; they only affect node-identity handling on the
//   OUTGOING/INCOMING DOM diff, never paint anything).
//
// HONESTY (LAWS-AUDIT B26): this module never owns chart data, never
// re-renders/recomputes the SVG — it only decides whether the just-rendered
// SVG string plays its already-authored CSS draw-in animation or is treated
// as already-settled. onAdopt operates purely on class names
// (.chart-draw/.chart-settled), mirroring exactly what chart-anim.js's own
// applyAnim() already does for every non-island chart — this module does not
// invent a new animation vocabulary, it only makes replay impossible by
// construction for the one chart that opts into node identity.
//
// WHAT THIS MODULE DOES NOT DO:
//   - Never fetches data, never owns state, never calls window.api.* (islands
//     don't own data — core/islands.js's own discipline rule).
//   - Never mutates the hash/id contract — that's islands.js's job.
//   - Never touches chart-anim.js's registration/observer, chart-hover.js, or
//     any other island kind's registration. chart-anim.js's MutationObserver
//     still fires on every render (including one that reuses an island's old
//     node) and still classifies non-island charts exactly as before.

import { registerIslandType } from '../core/islands.js';
import { escapeHtml } from '../lib.js';

/**
 * Build the data-* attribute string a view interpolates onto a chart's root
 * SVG element to opt it into the chart island.
 *
 * @param {string} chartKey  the SAME stable key already used for
 *   data-chart-key (e.g. `rel-trend-${releaseId}`) — reused verbatim as both
 *   the island id AND the freshness hash, since "the chart's data changed" is
 *   already exactly what a data-chart-key change means in this codebase
 *   (chart-anim.js's own first-appearance suppression uses the identical
 *   signal). Reusing it (rather than inventing a second hash) keeps the two
 *   gates from ever silently disagreeing about what counts as "the same
 *   chart".
 * @returns {string} e.g. `data-island="chart" data-island-id="..." data-island-hash="..."`
 *
 * Escaped defensively (the id/hash values here are internal route/entity keys,
 * never raw user text, but this component has no visibility into future
 * callers, matching counter-island.js's own defensive-escape precedent).
 */
export function chartIslandAttrs(chartKey) {
  const safeKey = escapeHtml(String(chartKey));
  return `data-island="chart" data-island-id="${safeKey}" data-island-hash="${safeKey}"`;
}

registerIslandType('chart', {
  onAdopt(el, info) {
    if (!el) return;

    if (info.isNew || !info.reused) {
      // First appearance of this chart-island id, OR a hash mismatch (the
      // chart's data genuinely changed — e.g. navigated to a different
      // release). Either way the FRESH string already won (islands.js's R1)
      // and already carries whatever .chart-draw/.chart-settled class
      // chart-anim.js's own applyAnim() decided for it based on the SAME
      // data-chart-key. Nothing further to do here — this branch exists only
      // to document that the fresh node is left exactly as rendered.
      return;
    }

    // info.reused === true: hash matched (same data-chart-key as before) —
    // the OLD live <svg> was re-inserted verbatim in place of the freshly
    // parsed one. This is the entire payoff of the chart island: the node
    // was never removed from the document, so no CSS animation on it can
    // possibly (re)start, and the browser never re-parses/re-lays-out the
    // (potentially large) inline SVG on this render. No class toggling is
    // needed or safe to do here — the reused node's classes already reflect
    // whatever state they settled into on ITS last real adoption; touching
    // them now would be pure churn with no data-driven justification (B26).
  },

  onDiscard() {
    // Chart islands own no timers/media/subscriptions to release (unlike the
    // counter island's in-flight rAF tween) — the discarded <svg> is simply
    // left for GC. Present as a no-op hook for symmetry/documentation, not
    // because there's cleanup work today.
  },
});
