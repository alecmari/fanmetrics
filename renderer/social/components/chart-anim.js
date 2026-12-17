// components/chart-anim.js — DOM-side chart draw-in enhancer.
//
// Implements the §6.3 non-restart rule from DESIGN-LANGUAGE.md:
//   - Chart draw-in is OFF by default (no chart opts in unless it explicitly
//     carries data-chart-anim="draw" on its root element).
//   - For any chart that DOES carry data-chart-anim="draw", applies .chart-draw
//     only on FIRST appearance of its data-chart-key value, and .chart-settled
//     (no animation) when the same key reappears after an #app innerHTML swap.
//   - This means even the wholesale re-parse of app.js does not replay the
//     draw-in for a chart whose data did not change.
//   - No Phase-2 chart opts in by default (animate:false everywhere), so the
//     de-facto shipped state is "no draw-in" — satisfying §6.3's hard floor.
//
// PHASE-5 D1 (selector partition, RENDER-ARCH-DECISION T-ISL-3 / MOTION-SPEC
// D4): a chart that opted into the 'chart' island kind (components/
// chart-island.js) owns its OWN node-identity-based replay guarantee —
// chart-anim.js must not also classify it, or the two engines can race and
// double-classify the same node across a render tick. The query below
// excludes any node also carrying data-island="chart" so ownership is
// disjoint by construction: chart-anim.js owns every non-island
// data-chart-anim="draw" chart; the chart island owns exactly the one(s)
// that opted in via chartIslandAttrs().
//
// PHASE-5 D6 (rAF coalescing, n5 finding): islands can mount/adopt
// asynchronously AFTER the initial #app innerHTML swap (a second, later
// mutation on the same #app subtree). Without coalescing, that second
// mutation would fire applyAnim() again against an already-advanced
// _prevKeys from the first pass, risking a mis-/double-classification for a
// chart whose key only materializes post-adoption. Fix: batch every
// MutationObserver callback within one animation frame into a SINGLE
// applyAnim() pass via requestAnimationFrame, so both engines always
// classify against one stable, settled post-tick DOM — never a half-adopted
// intermediate state.
//
// Boot wiring: initChartAnim() is called once from app.js immediately after
// initChartTooltip(). Uses a MutationObserver on #app (coalesced via rAF, see
// D6 above), not a per-render callback, so it requires zero coupling to
// app.js's render body.
//
// initChartAnim() is idempotent: subsequent calls are no-ops.

import { onAppCommit, hasChildListChange } from '../core/commit-hook.js';

let _inited = false;
let _prevKeys = new Set(); // keys seen in the previous render pass
let _rafHandle = null; // pending coalesced applyAnim() pass, or null

/**
 * Inspect all #app charts with data-chart-anim="draw" (excluding any node
 * owned by the 'chart' island kind — see D1 above) and classify each as
 * "draw" (new key, animate in) or "settled" (same key as previous pass,
 * skip animation). Updates _prevKeys for the next pass.
 *
 * This is the pure set-compare logic. It is also exported as decideAnim for
 * unit testing without jsdom (see tests/chart-anim.test.js).
 */
function applyAnim() {
  const app = document.getElementById('app');
  if (!app) return;

  const next = new Set();
  const nodes = app.querySelectorAll(
    '[data-chart-anim="draw"][data-chart-key]:not([data-island="chart"])'
  );

  nodes.forEach((el) => {
    const key = el.getAttribute('data-chart-key');
    if (!key) return;
    next.add(key);

    if (_prevKeys.has(key)) {
      // Same key as last render — data did not change, suppress animation.
      el.classList.add('chart-settled');
      el.classList.remove('chart-draw');
    } else {
      // New key — first appearance, play draw-in once.
      el.classList.add('chart-draw');
      el.classList.remove('chart-settled');
    }
  });

  _prevKeys = next;
}

/**
 * Schedule a single applyAnim() pass on the next animation frame, collapsing
 * any number of MutationObserver callbacks that land within the same frame
 * into exactly one classification pass (D6). Safe to call repeatedly — only
 * the last-scheduled call in a frame survives, and every call within a frame
 * observes the SAME already-scheduled handle so no extra frames are queued.
 */
function scheduleApplyAnim() {
  if (_rafHandle !== null) return; // already coalescing this frame
  _rafHandle = requestAnimationFrame(() => {
    _rafHandle = null;
    applyAnim();
  });
}

/**
 * Pure-function equivalent of the settle/draw set-comparison logic.
 * Exported so tests/chart-anim.test.js can assert on it without jsdom.
 *
 * @param {Set<string>} prevSet  - keys from the previous render pass
 * @param {Array<{key:string}>} nodesMeta - [{key}] array (simulates the DOM nodes)
 * @returns {Map<string,'draw'|'settled'>} decision per key
 */
export function decideAnim(prevSet, nodesMeta) {
  const result = new Map();
  for (const { key } of nodesMeta) {
    if (!key) continue;
    result.set(key, prevSet.has(key) ? 'settled' : 'draw');
  }
  return result;
}

/**
 * Boot the chart animation enhancer. Idempotent — safe to call multiple times.
 * Wires a MutationObserver on #app that fires applyAnim() on every render.
 * Must be called once at app init, immediately after initChartTooltip().
 */
export function initChartAnim() {
  if (_inited) return;

  const app = document.getElementById('app');
  if (!app) {
    // #app not yet in DOM — no-op. If the app mounts #app later, a future
    // call to initChartAnim() will still be blocked by _inited. This is fine
    // because app.js calls this after #app exists at DOMContentLoaded.
    return;
  }

  _inited = true;

  // MutationObserver on #app childList+subtree:
  // - app.js does a single `app.innerHTML = …` per render tick → one
  //   childList mutation on #app per tick, NOT per-descendant-node. Cheap.
  // - Survives every re-render; new screens/charts are automatically picked
  //   up without any new wiring call.
  // - D6: an island (components/chart-island.js) can mount/adopt
  //   asynchronously, firing a SECOND, later mutation on the same #app
  //   subtree after the initial innerHTML swap. Rather than calling
  //   applyAnim() synchronously per mutation (which could classify against a
  //   half-adopted intermediate DOM), every callback is coalesced via
  //   scheduleApplyAnim() into exactly one pass per animation frame — so
  //   both engines always classify against one stable, settled DOM.
  // 2026-09-27 optimize-16 w2c perf: rides the ONE shared commit observer
  // (core/commit-hook.js onAppCommit) instead of its own.
  onAppCommit((records) => { if (hasChildListChange(records)) scheduleApplyAnim(); });

  // Initial pass — handle any charts already present in the DOM. Run
  // immediately (not coalesced) since there is no competing mutation yet.
  applyAnim();
}
