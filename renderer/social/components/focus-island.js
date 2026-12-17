// components/focus-island.js — the 'focus' island kind (W-MOTION tail unit,
// RENDER-ARCH-DECISION.md T-ISL-4 / PHASE5-FIXLIST.md's SEQUENCED TAIL entry).
//
// Registers itself with core/islands.js AT IMPORT TIME (module-level side
// effect — same self-registration pattern as counter-island.js/
// chart-island.js). UNLIKE those two, this module exports NO `*Attrs()`
// helper for a view to opt a field into — there is no markup to write. The
// focus island is IMPLICIT: core/islands.js's harvestIslands()/adoptIslands()
// detect `doc.activeElement` themselves (when it's a text-entry element
// inside #app and not already claimed by an explicit island) and treat it as
// a synthetic `kind: 'focus'` island every render, automatically. This
// module supplies only that kind's onAdopt/onDiscard lifecycle hooks; all of
// the detection, id/hash derivation (stable selector via
// core/scroll-keeper.js's stableSelectorFor — never the live value, see
// islands.js's FOCUS ISLAND doc block for why), and DOM reconciliation lives
// in core/islands.js, which owns the harvest/adopt mechanism.
//
// Because there is no view call site to trigger the import, app.js imports
// this module directly (a plain ESM import — the same "self-register at
// import" wiring counter-island.js/chart-island.js use, just triggered from
// the shell's boot-time import list instead of a view's render-time import,
// since no view naturally reaches for this module otherwise).
//
// THE CARET-RACE GUARANTEE (PHASE5-FIXLIST.md T-ISL-4 row, "onAdopt must
// preserve selectionStart/End/value"): islands.js re-inserts the SAME live
// <input>/<textarea> DOM node in place of the freshly-rendered one when the
// field's stable selector still resolves in the fresh render. Because it is
// the identical node (never cloned, never re-created), `.value` is already
// exactly what the user typed — nothing to copy or replay there.
//
// FOCUS ITSELF IS NOT "free" — a genuine browser behavior verified via live
// Electron (a hand-rolled DOM shim cannot reproduce this, which is exactly
// why this was caught live and not by the unit suite): detaching a focused
// element from the document (islands.js's harvestIslands does a real
// `removeChild`, however briefly, before adoptIslands re-inserts it)
// immediately blurs it — `document.activeElement` reverts to `<body>` the
// instant the node leaves the tree, and re-inserting the SAME node elsewhere
// does NOT automatically restore focus or the selection range. So this hook
// DOES do real work on the reused branch: it explicitly re-focuses the node
// and restores `selectionStart`/`selectionEnd` from the snapshot
// harvestIslands captured (info.selStart/info.selEnd) BEFORE the detach —
// this is the actual caret-preservation work, not documentation of a
// free guarantee. `preventScroll: true` mirrors scroll-keeper.js's
// restoreFocus() so re-focusing here can't itself cause a scroll jump.
//
// WHAT THIS MODULE DOES NOT DO:
//   - It never fetches data, never owns state, never calls window.api.* —
//     islands don't own data (core/islands.js's own discipline rule).
//   - It never mutates the hash/id contract, never decides WHICH element
//     counts as focusable, and never walks the DOM itself — all of that is
//     core/islands.js's job (the element-shape test, the selector, the
//     harvest/detach, the fresh-side re-insertion). This module is pure
//     lifecycle hooks, same shape as counter-island.js/chart-island.js.
//   - It does NOT replace or disable app.js's TYPE-01 typing-defer guard or
//     scroll-keeper.js's snapshotFocus/restoreFocus — both stay exactly as
//     they are (RENDER-ARCH-DECISION: "KEPT as belt-and-braces, not
//     removed"). This island is the SECOND line of defense for the renders
//     TYPE-01 intentionally still allows through; restoreFocus() detects
//     when this island already handled a field (via the live-only
//     `_saFocusIslandReadopted` marker islands.js sets) and skips it to
//     avoid a double-restore race.

import { registerIslandType } from '../core/islands.js';

registerIslandType('focus', {
  onAdopt(el, info) {
    // info.reused === true is the ONLY branch that ever fires for this kind
    // in production — core/islands.js's adoptIslands() only calls this
    // island's onAdopt when it successfully re-inserted the live node
    // (see islands.js's "Implicit focus island (T-ISL-4) reconciliation"
    // block). There is no `info.isNew` case for an implicit island (nothing
    // "newly appears" — either the live node was reunited, or nothing
    // happens at all and this hook never runs), and no hash-mismatch case
    // (field-identity match IS the full freshness signal for this kind, per
    // islands.js's doc block) — but both are handled defensively below so a
    // future change to the reconciliation logic degrades safely rather than
    // throwing.
    if (!el) return;
    if (!info || !info.reused) return;

    // The re-adopted node IS the exact live element the user was typing
    // into (same object identity, so .value is already correct with zero
    // further work) — but the detach/reinsert cycle blurred it (see the
    // module header's FOCUS ITSELF IS NOT "free" note), so focus and the
    // caret/selection must be explicitly restored here, same shape as
    // scroll-keeper.js's restoreFocus() (preventScroll + clamp-to-length),
    // reusing the selStart/selEnd snapshot islands.js captured at harvest
    // time (before the detach) rather than re-reading it now (the node has
    // no selection state to read post-detach — it was never focused between
    // harvest and this call).
    try {
      if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    } catch (_) { /* best-effort */ }
    if (info.selStart != null && typeof el.setSelectionRange === 'function') {
      try {
        const len = el.value != null ? String(el.value).length : 0;
        const s = Math.min(info.selStart, len);
        const e = Math.min(info.selEnd != null ? info.selEnd : info.selStart, len);
        el.setSelectionRange(s, e);
      } catch (_) { /* type doesn't support selection (e.g. number/date inputs) */ }
    }
  },

  onDiscard(el) {
    // The field that was focused no longer exists in the fresh render (route
    // changed, filtered out, etc.). Nothing to release — no timers/media/
    // subscriptions are owned by a focus island (unlike counter-island.js's
    // in-flight rAF tween). Clear the live-only readoption marker defensively
    // so a detached, never-to-be-reinserted node doesn't carry stale state if
    // anything else ever inspects it.
    if (el) {
      try { el._saFocusIslandReadopted = false; } catch (_) { /* best-effort */ }
    }
  },
});
