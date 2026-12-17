// core/commit-hook.js — THE ONE COMMIT OBSERVER.
//
// 2026-09-27 optimize-16 w2c perf. Five modules each hung their own
// MutationObserver on the #app subtree (chart-hover, chart-anim, chart-fit,
// overlay-modality, and the geo-map boot in app.js), so every commit woke five
// callbacks, each re-scanning the whole tree. This is the one shared observer:
// subscribers receive the SAME batch of records and look only at what the
// batch added or removed.
//
//   onAppCommit(fn) → unsubscribe()   fn(records) runs once per batch.
//
// Observed: childList + subtree, plus the `hidden` / `aria-hidden`
// attributes (overlay-modality's open/close edge). Childlist-only
// subscribers skip attribute-only batches with `hasChildListChange()`.
// Root: #app, else <body> (overlay-modality's historical fallback).
// Kept out of core/render-regions.js, which is DOM-free by contract.

const _commitSubs = new Set();
let _commitObserver = null;

function _ensureCommitObserver() {
  if (_commitObserver) return true;
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return false;
  const root = document.getElementById('app') || document.body;
  if (!root) return false;
  _commitObserver = new MutationObserver((records) => {
    for (const fn of Array.from(_commitSubs)) {
      try { fn(records); } catch (_) { /* one subscriber must never starve the rest */ }
    }
  });
  _commitObserver.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-hidden'] });
  return true;
}

/** Subscribe to every #app commit batch. Returns an unsubscribe function. */
export function onAppCommit(fn) {
  if (typeof fn !== 'function') return () => {};
  _commitSubs.add(fn);
  _ensureCommitObserver();
  return () => { _commitSubs.delete(fn); };
}

/** True when a batch added or removed nodes (not only attribute flips). */
export function hasChildListChange(records) {
  if (!records) return true;
  for (const r of records) if (r.type === 'childList') return true;
  return false;
}

/**
 * Every element in the batch's ADDED subtrees that matches `selector`
 * (the added root itself included), de-duplicated, still connected.
 */
export function addedMatching(records, selector) {
  const out = new Set();
  if (!records) return [];
  for (const r of records) {
    if (r.type !== 'childList' || !r.addedNodes) continue;
    for (const n of r.addedNodes) {
      if (!n || n.nodeType !== 1) continue;
      if (typeof n.matches === 'function' && n.matches(selector)) out.add(n);
      if (typeof n.querySelectorAll === 'function') for (const m of n.querySelectorAll(selector)) out.add(m);
    }
  }
  return Array.from(out).filter((n) => n.isConnected !== false);
}

/** Test seams. */
export function _commitSubscriberCount() { return _commitSubs.size; }
export function _resetCommitHookForTest() {
  if (_commitObserver && typeof _commitObserver.disconnect === 'function') _commitObserver.disconnect();
  _commitObserver = null;
  _commitSubs.clear();
}
