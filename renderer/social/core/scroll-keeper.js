// renderer/social/core/scroll-keeper.js
//
// Route-keyed scroll memory + best-effort focus preservation for the central
// render cycle in app.js.
//
// WHY A MODULE:
//   render() in app.js uses module-level variables (_scrollByRoute, _lastRoute)
//   to implement same-route scroll preservation. Keeping those variables here
//   makes them unit-testable without running the full Electron renderer.
//
// WHAT THIS DOES:
//   - Per-route scroll memory: each route remembers its last .content scrollTop
//     so navigating away and back lands on the same spot.
//   - Same-route restore: any render that does NOT change the route restores the
//     scroll position captured just before the innerHTML swap (prevents the
//     "snaps to top on every filter change" UX bug).
//   - Route-change reset: switching routes resets to the destination's saved
//     position (or 0 for first visit), which is the normal browser expectation.
//   - Content-shrink clamp: restore is clamped to el.scrollHeight - el.clientHeight
//     so a shorter post-render layout never leaves the page below the fold.
//   - Focus preservation: if the focused element (document.activeElement) is
//     inside the re-rendered region and has a stable selector, the equivalent
//     element is re-focused after the innerHTML swap. Best-effort; never throws.

// ---------------------------------------------------------------------------
// Internal state (module-level so it survives across render calls)
// ---------------------------------------------------------------------------

const _scrollByRoute = new Map();
let _lastRoute = null;
// 2026-09-24 optimize-16 Scroll K — one scroll plane per screen. Screens that
// used to scroll inner panes (Content, Music, Settings, Ask, Reports) now all
// scroll `.content`, so the plane's memory has to be keyed finer than the
// route name ('explore' hosts Audience, Ask and Reports; 'music' hosts every
// release) and has to know Back from a fresh navigation. Both are OPT-IN via
// captureBeforeRender's third argument, so a caller that passes nothing keeps
// the exact behaviour above.
let _lastKey = null;
let _pendingKey = null;
let _lastScope = null;
let _pendingScope = null;
const _seenEntries = new WeakSet();

// ---------------------------------------------------------------------------
// Exported helpers
// ---------------------------------------------------------------------------

/**
 * Read the current .content scrollTop. Returns 0 when DOM is unavailable.
 * @param {Document} [doc]
 * @returns {number}
 */
export function contentScrollTop(doc) {
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!d) return 0;
  const el = d.querySelector('.content');
  return el ? el.scrollTop : 0;
}

/**
 * Capture scroll state before an innerHTML swap.
 *
 * @param {string} incomingRoute  — the route state.route is about to render
 * @param {Document} [doc]
 * @returns {{ currentY: number, targetY: number, sameRoute: boolean }}
 *   currentY  – live .content scrollTop right now (used to persist outgoing route)
 *   targetY   – scroll position to restore after the swap
 *   sameRoute – true when the route key did not change
 */
export function captureBeforeRender(incomingRoute, doc, opts) {
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  const o = (opts && typeof opts === 'object') ? opts : {};
  const currentY = contentScrollTop(d);
  // `sameRoute` keeps its ROUTE meaning (focus + transitions read it); the
  // scroll decision below uses the finer key when one is supplied.
  const sameRoute = _lastRoute === incomingRoute;
  const key = (o.scrollKey != null && o.scrollKey !== '') ? String(o.scrollKey) : incomingRoute;
  const outgoing = _lastKey ?? _lastRoute;

  // Persist the outgoing view's scroll so a back-navigation returns to the
  // same spot. Always save (even 0) so a deliberate scroll-to-top + navigate
  // away is honored on return.
  if (outgoing) _scrollByRoute.set(outgoing, currentY);

  // `scope` is the artist: a change of artist is always a fresh start.
  const scope = o.scope != null ? String(o.scope) : null;
  const scopeChanged = scope != null && _lastScope != null && scope !== _lastScope;

  let targetY;
  if (scopeChanged) {
    targetY = 0;                                 // artist switch → top
  } else if (outgoing === key) {
    targetY = currentY;                          // in-place re-render → keep as-is
  } else if (typeof o.restore === 'boolean' || 'historyEntry' in o) {
    // Scroll K: a FRESH navigation (a new route, section, release, segment,
    // or artist) starts at the top; only a history travel (Back/Forward —
    // an entry this keeper has already seen) returns to the saved spot.
    const entry = o.historyEntry;
    const travel = typeof o.restore === 'boolean'
      ? o.restore
      : !!(entry && typeof entry === 'object' && _seenEntries.has(entry));
    targetY = travel ? (_scrollByRoute.get(key) ?? 0) : 0;
  } else {
    targetY = _scrollByRoute.get(key) ?? 0;      // legacy: route change → saved or top
  }
  if (o.historyEntry && typeof o.historyEntry === 'object') _seenEntries.add(o.historyEntry);
  _pendingKey = key;
  _pendingScope = scope;

  return { currentY, targetY, sameRoute };
}

/**
 * Apply scroll restoration after an innerHTML swap.
 * Clamps targetY to the new content scrollHeight so a shorter layout never
 * leaves the page below the fold.
 *
 * @param {number}   targetY
 * @param {Document} [doc]
 */
export function applyAfterRender(targetY, doc) {
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!d) return;
  try {
    const el = d.querySelector('.content');
    if (el) {
      const maxY = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.min(targetY, maxY);
    }
  } catch (_) { /* DOM unavailable */ }
}

/**
 * Record that the route was committed. Must be called AFTER the innerHTML
 * swap so _lastRoute reflects what is now in the DOM, not what was there
 * before.
 *
 * @param {string} route
 */
export function commitRoute(route) {
  _lastRoute = route;
  _lastKey = _pendingKey ?? route;
  _pendingKey = null;
  if (_pendingScope != null) _lastScope = _pendingScope;
  _pendingScope = null;
}

/**
 * Reset all route-keyed memory (used for testing; not called in production).
 */
export function resetForTest() {
  _scrollByRoute.clear();
  _lastRoute = null;
  _lastKey = null;
  _pendingKey = null;
  _lastScope = null;
  _pendingScope = null;
}

// ---------------------------------------------------------------------------
// Route-change focus management (ACCESSIBILITY-AUDIT.md §2.2 BLOCKER)
// ---------------------------------------------------------------------------

/**
 * Move focus to the routed screen's landmark after a REAL route change.
 *
 * Every #app.innerHTML swap (app.js render()) wipes focus back to <body> —
 * without this, a screen-reader user gets no announcement and a keyboard user
 * must re-Tab from the very top of the page on every navigation. The fix is
 * scoped to actual route changes only: `sameRoute` (from captureBeforeRender)
 * is true for data-only re-renders (activity ticks, scrape progress, drawer
 * open/close, filter changes) — those must NOT steal focus out from under a
 * user who is mid-interaction, so this is a no-op when sameRoute is true.
 *
 * Prefers the new screen's first heading (h1/h2 carrying the natural reading
 * start) so a screen reader announces the screen's name; falls back to the
 * <main id="main-content"> landmark itself when no heading is present. Uses
 * `preventScroll: true` so focusing never causes a scroll jump — the
 * scroll-keeper's own restoreAfterRender already owns scroll position.
 *
 * Best-effort: never throws (mirrors snapshotFocus/restoreFocus).
 *
 * @param {boolean} sameRoute — from captureBeforeRender(...).sameRoute
 * @param {Document} [doc]
 */
export function moveFocusOnRouteChange(sameRoute, doc) {
  if (sameRoute) return;
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!d) return;
  try {
    const main = d.getElementById('main-content');
    if (!main) return;
    const heading = main.querySelector('h1, h2');
    const target = heading || main;
    if (typeof target.focus !== 'function') return;
    // Headings aren't natively focusable — give it a programmatic-only
    // tabindex so .focus() actually lands there (mirrors the <main> pattern).
    if (heading && !heading.hasAttribute('tabindex')) {
      heading.setAttribute('tabindex', '-1');
    }
    target.focus({ preventScroll: true });
  } catch (_) { /* DOM unavailable or focus() unsupported in this env */ }
}

// ---------------------------------------------------------------------------
// Focus preservation
// ---------------------------------------------------------------------------

/**
 * Derive a stable CSS selector for an element so we can re-focus its
 * equivalent node after the innerHTML swap. Returns null when no stable
 * identity is available (best-effort: never throws).
 *
 * Identity priority (most → least stable):
 *   1. #id attribute
 *   2. [data-action] + [value] — filter/toggle controls
 *   3. [data-action] alone — buttons/chips with a single instance per screen
 *   4. [name] on form controls — input/select inside a known form
 *   5. .chart-hit[data-cs][data-cl] — an SVG chart datum circle (W-INTERACT-
 *      FIX-2 send-back Bug 5, below)
 *
 * @param {Element} el
 * @returns {string|null}
 */
export function stableSelectorFor(el) {
  if (!el) return null;
  try {
    if (el.id) return `#${CSS.escape(el.id)}`;
    const action = el.dataset && el.dataset.action;
    if (action) {
      // S3 QA bug 4 (live-qa root cause): plain <button> siblings sharing one
      // data-action (zoom presets, prev/next pagers, segmented pills) have no
      // DOM .value, so the bare-action fallback always re-focused the FIRST
      // sibling — and because this generic restore re-runs on every render
      // (incl. async fetch resolves), it clobbered any locally-correct
      // restore. Discriminate on the house data-* variant attributes first.
      //
      // S6-CLOSE-1 FIX 1 (live-qa root cause): 'platform' and 'type' were
      // missing from this list — Content->Library's platform/type filter
      // chips (screens/content/library/view.js's chip(), data-action=
      // "posts-set-platform"/"posts-set-type") are same-action siblings
      // discriminated ONLY by data-platform/data-type (the "All" chip carries
      // data-platform="" — an empty string, still a real, distinct identity
      // from a real platform key), so every chip on the row collapsed to the
      // same bare `[data-action="posts-set-platform"]` selector and focus
      // always snapped back to the FIRST chip after a filter change. This is
      // not unique to Library: the SAME pattern (same-action sibling buttons
      // discriminated only by data-platform or data-type) already exists
      // across Music (seg-platform-tab, demo-platform-tab, geo-platform-tab,
      // release-detail-toggle-platform, discography-group-type) and Explore
      // (explore-toggle-platform, compare-toggle-platform) — adding both keys
      // here fixes the focus law for all of them at once, matching the
      // law's actual coverage to how widely data-platform/data-type are
      // already used as sibling discriminators in this codebase.
      //
      // U10-A11Y (2026-07-24): 'route' added — same bug class, measured live.
      // EVERY navigation control in the shell is `data-action="route"` +
      // `data-route="<id>"`: the topbar primaries, the account/More menu items,
      // and the artist-switch Roster button. Without a discriminator they all
      // collapsed to the bare `[data-action="route"]` selector, so after any
      // re-render that destroyed the focused route control, restoreFocus()
      // focused the FIRST match in DOM order — the Roster button, which sits
      // left of the route cluster. Reproduced: open the account menu by
      // keyboard, Tab to "Data", press Escape; focus landed on Roster, a
      // control the user never touched (WCAG 2.4.3 Focus Order). Logged in
      // <scratchpad>/phase2/logs/u10-a11y.md.
      //
      // W6-A3-2 (2026-08-18, static audit): the ten short house discriminators
      // below were missing, so every same-action sibling row that identifies
      // itself with one of them collapsed to the bare `[data-action="…"]`
      // selector and restoreFocus() snapped to the FIRST match. Measured on
      // the real modules: Connections `lane`/`att`/`how`/`step`/`stepnav`
      // (screens/connections/handlers.js boardActions, which re-render and
      // never refocus) all produced bare selectors, so keyboard "next →"
      // returned focus to "← back", a lane switch to the first lane pill, and
      // `step`/`how` on card N to card 1. Same mechanism, same commit:
      // content/table.js `page`+data-p, content/filters.js `win`+data-w /
      // `sortchip`+data-k / `thstep`+data-v, content/calendar.js `day`+data-d
      // and `calpg`, content/posts.js `lane`+data-lane. The focus island
      // (core/islands.js:88-99) saves text inputs only, so buttons are not
      // covered by it. CONNECTIONS-REFINED.html:1588-1599 makes post-render
      // focus return an explicit contract ("focus moves to the live control
      // beside it"); extending the key list here satisfies it once for every
      // screen instead of per-screen refocus() ports.
      if (el.dataset.sortKey) return `[data-action="${CSS.escape(action)}"][data-sort-key="${CSS.escape(el.dataset.sortKey)}"]`;
      for (const key of ['value', 'dir', 'range', 'group', 'section', 'metric', 'ref', 'platform', 'type', 'route',
        'uid', 'i', 'd', 'id', 'v', 'w', 'k', 'p', 'lane', 'm']) {
        const dv = el.dataset[key];
        if (dv != null && dv !== '') {
          return `[data-action="${CSS.escape(action)}"][data-${key}="${CSS.escape(dv)}"]`;
        }
      }
      // 'platform'/'type' specifically use "" as a real, always-present
      // sentinel value for the "All" chip (screens/content/library/view.js's
      // chip(): `dataVal == null ? '' : String(dataVal)`) — unlike the keys
      // above, where an empty/missing data-* attribute means "this variant
      // doesn't apply here", "" on data-platform/data-type IS the identity of
      // the All chip, not an absence of one. `[data-platform=""]` is a valid,
      // exact-match CSS attribute selector, so honor it here rather than
      // falling through to the ambiguous bare-action selector.
      for (const key of ['platform', 'type']) {
        const dv = el.dataset[key];
        if (dv === '') {
          return `[data-action="${CSS.escape(action)}"][data-${key}=""]`;
        }
      }
      const val = el.value != null ? String(el.value) : null;
      if (val !== null && val !== '') {
        return `[data-action="${CSS.escape(action)}"][value="${CSS.escape(val)}"]`;
      }
      return `[data-action="${CSS.escape(action)}"]`;
    }
    const name = el.getAttribute('name');
    if (name) return `[name="${CSS.escape(name)}"]`;
    // W-INTERACT-FIX-2 (send-back Bug 5): a roving-tabindex chart datum
    // circle (chart-core.js's hitTarget(), `.chart-hit[data-inspect]`) has
    // NEITHER an id NOR a data-action (the real 'lens-open' action lives one
    // level up, on the chart's WRAPPER — see W-INTERACT-FIX-1's own
    // '_resolveInspectHit' comment in app.js for the same "action lives one
    // level up" fact) NOR a `name` attribute — so every branch above always
    // fell through to null for it, meaning snapshotFocus()/restoreFocus()
    // silently did nothing for a focused chart point, and Esc-closing a Lens
    // opened from one left `document.activeElement` on `<body>` instead of
    // returning to the inspected datum (live QA finding 5). `data-cs`
    // (series name) + `data-cl` (the point's label/date) together are a
    // real, stable identity FOR THIS ELEMENT WITHIN ITS OWN CHART — the
    // exact same `${seriesName}|${date}` pair components/lens.js's own
    // `anchorKey` already uses to identify a datum, so this selector and
    // ctx.lens.anchorKey can never disagree about which point is "the same
    // one". Scoped to `.chart-hit` specifically (never a generic SVG
    // fallback) since that class name is the one, deliberate marker every
    // chart-core.js hit target carries.
    if (el.classList && el.classList.contains('chart-hit')) {
      const cs = el.dataset && el.dataset.cs;
      const cl = el.dataset && el.dataset.cl;
      if (cs && cl) {
        return `.chart-hit[data-cs="${CSS.escape(cs)}"][data-cl="${CSS.escape(cl)}"]`;
      }
    }
  } catch (_) { /* CSS.escape may be unavailable in tests */ }
  return null;
}

/**
 * Snapshot the currently-focused element's stable selector, if any.
 *
 * @param {Document} [doc]
 * @returns {string|null}
 */
export function snapshotFocus(doc) {
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!d) return null;
  try {
    const el = d.activeElement;
    // Only preserve focus for elements that are inside the re-rendered region
    // (#app). Body/null focus doesn't need preservation.
    const app = d.getElementById('app');
    if (!el || !app || !app.contains(el)) return null;
    const selector = stableSelectorFor(el);
    if (!selector) return null;
    // Preserve the caret/selection for text-like inputs. Without this, a
    // re-render that fires on every keystroke (e.g. the geo search) re-focuses
    // a freshly-parsed input whose caret defaults to 0 — so each typed
    // character inserts at the front and the text comes out reversed.
    let selStart = null;
    let selEnd = null;
    try {
      if (typeof el.selectionStart === 'number') {
        selStart = el.selectionStart;
        selEnd = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.selectionStart;
      }
    } catch (_) { /* selectionStart unsupported on this input type (number/date/etc.) */ }
    return { selector, selStart, selEnd };
  } catch (_) {
    return null;
  }
}

/**
 * Restore focus to the element matching `selector` inside the new DOM.
 * Silently no-ops when the element no longer exists (e.g. a chip that was
 * deselected and removed from the DOM).
 *
 * When multiple matches exist we pick the first. This is intentional —
 * filter controls are typically unique within a screen; if there happens
 * to be a duplicate, focusing the first is better than not focusing at all.
 *
 * T-ISL-4 (RENDER-ARCH-DECISION, focus island — kept as belt-and-braces, NOT
 * removed): this function still runs unconditionally after every render. But
 * when core/islands.js's adoptIslands() already re-adopted the live focused
 * node in place (same node identity, caret/selection untouched — see
 * islands.js's FOCUS ISLAND doc block), the element carries a live-only
 * `_saFocusIslandReadopted` marker. Detect that here and skip re-running
 * .focus()/.setSelectionRange() on it — the field never lost focus in the
 * first place, so a second restore pass is redundant and, on some platforms,
 * can visibly reset scroll-into-view or a text selection direction. This is
 * a plain property read (no import from core/islands.js — scroll-keeper.js
 * stays dependency-free per its own TESTABILITY note), and it is read-only:
 * scroll-keeper never sets or clears the marker, only islands.js does.
 *
 * @param {string|null} selector
 * @param {Document}    [doc]
 */
export function restoreFocus(snap, doc) {
  if (!snap) return;
  const d = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!d) return;
  // Back-compat: accept either a bare selector string or the
  // { selector, selStart, selEnd } object produced by snapshotFocus.
  const selector = typeof snap === 'string' ? snap : snap.selector;
  const selStart = typeof snap === 'string' ? null : snap.selStart;
  const selEnd = typeof snap === 'string' ? null : snap.selEnd;
  if (!selector) return;
  try {
    const el = d.querySelector(selector);
    if (!el || typeof el.focus !== 'function') return;
    if (el._saFocusIslandReadopted === true) return; // T-ISL-4: island already restored this exact node — no double-restore.
    el.focus({ preventScroll: true });
    // Restore the caret/selection (clamped to the new value length) so typing
    // during per-keystroke re-renders keeps the caret where the user left it.
    if (selStart != null && typeof el.setSelectionRange === 'function') {
      const len = el.value != null ? String(el.value).length : 0;
      const s = Math.min(selStart, len);
      const e = Math.min(selEnd != null ? selEnd : selStart, len);
      try { el.setSelectionRange(s, e); } catch (_) { /* type doesn't support selection */ }
    }
  } catch (_) { /* DOM unavailable or selector invalid */ }
}
