// renderer/social/core/roving-tabindex.js — W-INT-6 (docs/v5-redesign/
// INTERACTION-SPEC.md §5 point 2, §7 W-INT-6, §9 Wave Verification Item #6).
//
// THE GAP THIS FILLS (verbatim from the spec's own correction, §2 shared
// spine + §5): "roving tabindex — which must be BUILT, not cited... this
// pattern does not exist in the renderer today (the calendar grid uses
// native-button arrow-nav, app.js's E-10 block, not roving tabindex)." E-10
// stays exactly as-is (it works over native `<button role="gridcell">`
// elements, which get Enter/Space activation for free from the tag itself —
// there is no reason to touch a pattern that already works). This module is
// the NEW, GENERIC mechanism §5's own risk register calls for: on a dense
// chart with up to `MAX_HITS` (chart-core.js) `.chart-hit[data-inspect]`
// circles, making every one of them a `tabindex="0"` stop would be "a wall of
// affordances and a tab-trap of hundreds of stops" (§5.1). Only the ACTIVE
// datum in a roving group is a real Tab stop (`tabindex="0"`); every sibling
// is `tabindex="-1"` (still focusable via .focus(), never via sequential
// Tab) and reached by ArrowLeft/ArrowRight — the exact ARIA "roving
// tabindex" pattern (WAI-ARIA Authoring Practices §Managing Focus).
//
// SCOPE (deliberately narrow, matches what actually needs it): the ONLY
// dense, non-button INSPECT targets in the app today are the
// `.chart-hit[data-inspect]` circles W-INT-6 stamped onto the real lens-open
// charts (Explore overlay, Timeline overlay, Music release-detail, Today's
// goal-spark; S6-FIX-2 added Content's cohort-trajectory chart,
// screens/content/post-extras.js — the app's first live INSPECT/DRILL
// consumer on Content, closing a gap the S6 live-QA pass flagged). E-10's
// calendar grid, Explore's/Timeline's/Data's drill doors, and every
// `[data-pin]` button are already native `<button>`/`<a>` elements —
// Enter/Space activation and normal Tab order come free from the tag, so
// none of them need or get roving tabindex (stamping it on an ALREADY-a-
// real-Tab-stop element would just be redundant chrome, not a fix for
// anything). A screen opts a chart wrapper into roving tabindex by
// adding the `data-roving-group` attribute (see rovingGroupAttr below) — an
// ADDITIVE marker, never required for a chart to render or for INSPECT to
// work via click/`i` (mouse/hover-then-`i` continues to work identically
// whether or not a chart carries this attribute — see chart-tooltip.js's
// `lastHoveredHit()` path, unaffected by this module).
//
// WHY A MODULE (mirrors core/scroll-keeper.js's / core/drill-stack.js's
// rationale verbatim): the index math (which sibling is "active," where
// ArrowLeft/Right land, clamped at either end — never wraps, matching
// lens.js's stepLens() no-wrap posture so the two mechanisms agree) is a
// small, pure computation a test must be able to exercise without a real
// DOM. `applyRovingTabindex` is the one function that actually touches
// elements (setAttribute); it is intentionally tiny and defensive (never
// throws on a malformed/absent container) so the DOM-facing surface stays
// thin and the interesting logic (`nextRovingIndex`) is 100% pure.
//
// Renderer law: vanilla JS/ESM, no fetch, no dispatch of its own — arrow-key
// movement only MOVES FOCUS (mirrors E-10's own comment: "this only moves
// focus"). Activation (opening the Lens) is unchanged: Enter/`i` on the now-
// focused `.chart-hit` is handled by app.js's EXISTING D-38 keydown branch
// (Enter/Space on a `[role="button"]`) once this module also stamps
// `role="button"` on every roving member (done at render-string time by the
// caller via `rovingItemAttrs`, not here — this module only ever touches
// `tabindex`, never re-renders a node's other attributes).

/**
 * rovingGroupAttr() — HTML attribute fragment a chart wrapper stamps to opt
 * its `.chart-hit[data-inspect]` children into roving-tabindex management.
 * Purely a marker `initRovingTabindex()`'s delegated listener queries for —
 * carries no state itself.
 */
export function rovingGroupAttr() {
  return ' data-roving-group';
}

/**
 * rovingItemAttrs(isActive) — HTML attribute fragment for ONE roving member.
 * `isActive` decides tabindex (0 for the single active member, -1 for every
 * other member — the roving-tabindex pattern's own definition). Also stamps
 * `role="button"` so Enter/Space activation is free from app.js's existing
 * D-38 branch (`el.getAttribute('role') !== 'button'` gate) — no new
 * activation code needed, only the missing focus-stop plumbing.
 *
 * A view's FIRST roving member (index 0, matching nextRovingIndex's own
 * default-to-0 fallback below) should render with `isActive = true`; every
 * other member `false`. Once a real DOM roving group exists, applyRovingTabindex
 * keeps this in sync as focus moves — a view never needs to track "which one
 * is active" itself beyond the initial render.
 */
export function rovingItemAttrs(isActive) {
  return ` role="button" tabindex="${isActive ? '0' : '-1'}"`;
}

// ─── pure index math ────────────────────────────────────────────────────────

/**
 * nextRovingIndex(count, currentIndex, dir) → the next roving index, or
 * `currentIndex` unchanged if the move would go past either end (never
 * wraps — matches lens.js's stepLens() no-wrap posture: a datum that
 * doesn't exist stays where it is rather than jumping to the opposite end,
 * which would read as a random tab-away). `dir` is -1 (previous / ArrowLeft)
 * or +1 (next / ArrowRight). Returns 0 for a non-finite/negative
 * `currentIndex` (an unset "first render" state) so a fresh roving group
 * always has a valid start point.
 */
export function nextRovingIndex(count, currentIndex, dir) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  if (n === 0) return -1;
  const cur = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < n ? currentIndex : 0;
  const step = dir < 0 ? -1 : 1;
  const next = cur + step;
  if (next < 0 || next >= n) return cur; // no-op past either end — never wraps
  return next;
}

// ─── DOM-facing half ────────────────────────────────────────────────────────

/**
 * applyRovingTabindex(group, activeEl) — set `tabindex="0"` on `activeEl`
 * (must be a member of `group`) and `tabindex="-1"` on every OTHER
 * `[data-inspect]` descendant of `group`. Never throws on a malformed input
 * (missing querySelectorAll/setAttribute — the same defensive posture as
 * lens.js's `siblingEntries`/chart-tooltip.js's DOM guards, since this may
 * run against a stub/fake element in a non-jsdom test harness).
 */
export function applyRovingTabindex(group, activeEl) {
  if (!group || typeof group.querySelectorAll !== 'function') return;
  let members;
  try {
    members = Array.from(group.querySelectorAll('[data-inspect]'));
  } catch (_) {
    return;
  }
  for (const el of members) {
    if (!el || typeof el.setAttribute !== 'function') continue;
    el.setAttribute('tabindex', el === activeEl ? '0' : '-1');
  }
}

let _inited = false;

/**
 * initRovingTabindex() — ONE delegated ArrowLeft/ArrowRight keydown listener
 * (idempotent; call once at boot beside initChartTooltip()/initScopeBrush(),
 * NOT a new document-capture listener — this uses the SAME bubble-phase
 * `keydown` posture as the rest of app.js's keyboard floor, so it composes
 * with the existing single listener rather than adding a second one; see
 * app.js's own keydown block, which this module does NOT duplicate — a
 * screen wires roving navigation by calling this once at module load, same
 * self-registering pattern as chart-tooltip.js/scope-brush.js).
 *
 * Only engages when `document.activeElement` is itself a `[data-inspect]`
 * member of a `[data-roving-group]` ancestor (an element E-10's own
 * gridcell branch and app.js's Lens arrow-step branch never touch — those
 * check `role="gridcell"` / `state.lens` respectively, so all three arrow-key
 * mechanisms are mutually exclusive by construction, never racing over the
 * same keypress). Moves focus only — activation stays on the EXISTING D-38
 * Enter/Space branch (role="button" is stamped by rovingItemAttrs above).
 */
export function initRovingTabindex() {
  if (_inited || typeof document === 'undefined') return;
  _inited = true;
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const el = document.activeElement;
    if (!el || !el.hasAttribute || !el.hasAttribute('data-inspect')) return;
    const group = el.closest ? el.closest('[data-roving-group]') : null;
    if (!group) return;
    let members;
    try {
      members = Array.from(group.querySelectorAll('[data-inspect]'));
    } catch (_) {
      return;
    }
    const cur = members.indexOf(el);
    if (cur === -1) return;
    const dir = event.key === 'ArrowRight' ? 1 : -1;
    const next = nextRovingIndex(members.length, cur, dir);
    if (next === cur) return; // no-op past either end
    event.preventDefault();
    applyRovingTabindex(group, members[next]);
    members[next].focus();
  });
}
