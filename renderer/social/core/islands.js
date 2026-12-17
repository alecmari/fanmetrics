// core/islands.js — the Stable Islands primitive (RENDER-ARCH-DECISION.md
// Proposal C, unit T-ISL-1).
//
// WHY THIS EXISTS:
//   app.js's render() swaps `#app.innerHTML` WHOLESALE on every state change —
//   data ticks, scrape progress, drawer toggles, filter changes (app.js:869,
//   the swap site). That model is the codebase's single most valuable
//   property (pure `state -> HTML string -> commit`, no reconciliation
//   surface to get wrong) and RENDER-ARCH-DECISION.md keeps it as the default
//   for everything. But a handful of moments genuinely need the SAME DOM node
//   to survive a re-render — an odometer mid-tween, a chart that must not
//   replay its draw-in, a focused input's caret — and the swap destroys node
//   identity every time regardless of whether the underlying value changed.
//
//   This module is a small, opt-in "survive-the-swap" bracket around the one
//   swap line, generalizing patterns already shipping ad hoc in this codebase
//   (the post-drawer sibling mount at app.js:498-532, the portaled dropdown
//   engine, chart-anim.js's keyed first-appearance suppression) into one
//   first-class mechanism. It is a SCALPEL applied at ~4-5 places motion/
//   media/focus need continuity — not a reconciliation layer, and it does
//   NOT replace the swap anywhere it isn't explicitly opted into.
//
// THE CONTRACT (enumerated island kinds only; enforced by registerIslandType,
// not by convention):
//   A view marks a subtree as an island by giving its root element:
//     data-island="<kind>"                — one of the registered kinds
//     data-island-id="<stable-id>"         — stable across renders (e.g. the
//                                            metric name, chart key, field
//                                            name) so harvest/adopt can pair
//                                            the old node with its replacement
//     data-island-hash="<freshness-hash>"  — a STRING derived from the same
//                                            already-rendered inputs the view
//                                            uses (deterministic — R5). This is
//                                            the ONLY signal that decides
//                                            whether the old live node is kept
//                                            (hash unchanged -> re-adopt) or
//                                            discarded (hash changed -> the
//                                            freshly-rendered string wins,
//                                            full stop). A missing hash means
//                                            "always fresh, never stale" —
//                                            the safe default, matching
//                                            today's behavior.
//
// THE TWO BRACKET CALLS (app.js, sanctioned by LAWS-AUDIT B22 / T-ISL-1).
// Still exactly two CALL SITES, but each is a loop over the regions this pass
// is actually writing (154-7): one harvest+adopt token per written host,
// scoped to that host's subtree and nothing wider. `root` below therefore
// reads "the host being replaced", which was `#app` back when render() had a
// single wholesale swap and is a region host now.
//   1. harvestIslands(root) — called AFTER the existing `sa:dd:close-all`
//      dispatch (so an open dropdown is already portaled to document.body and
//      is never harvested) and BEFORE `app.innerHTML = ...`. Walks the
//      OUTGOING DOM, plucks out every `[data-island]` root by DETACHING it
//      (not cloning — the live node, listeners, playback state, caret, and
//      all, so an in-flight odometer tween or a video mid-playback survives),
//      and parks it in a token-scoped registry keyed by (kind, id).
//   2. adoptIslands(app, token) — called immediately AFTER the innerHTML
//      swap and BEFORE applyRestore(). Walks the FRESH DOM for
//      `[data-island]` placeholders the new HTML string just introduced. For
//      each:
//        - no matching harvested node (first appearance) -> leave the fresh
//          node as rendered; call the kind's onAdopt(freshEl, { isNew: true }).
//        - matching harvested node + SAME hash -> discard the fresh string's
//          node, re-insert the OLD live node in its place (node identity
//          preserved -> R1 "fresh render string always wins" is satisfied
//          vacuously because the string was IDENTICAL by construction of the
//          hash match); call onAdopt(oldEl, { isNew: false, reused: true }).
//        - matching harvested node + DIFFERENT hash -> the value genuinely
//          changed. The FRESH string's node is kept (never the stale one —
//          this is R1, non-negotiable: freshness always wins on a mismatch).
//          The kind's onAdopt(freshEl, { isNew: false, reused: false,
//          previousEl: oldEl }) is called so e.g. a counter can read the old
//          node's last-rendered value off it before it is discarded, to tween
//          from old -> new.
//      Every parked node NOT claimed by a placeholder in the new DOM (screen
//      navigated away, row removed, etc.) is discarded: its kind's onDiscard
//      is called (R2) and the detached node is left to be garbage collected.
//
// SVG-SAFE: harvest/adopt operate on DOM nodes via standard Node/Element
// methods (parentNode, removeChild, insertBefore, replaceWith) which work
// identically for SVG elements — no innerHTML round-trip of island internals
// ever happens (this module never re-parses a harvested node's markup; it
// only moves the live node). This is also the XSS invariant: island content
// is carried as already-created DOM, never re-serialized through a string and
// re-parsed, so nothing here can introduce a new injection surface.
//
// CAP: a soft per-render cap (ISLAND_CAP) protects against a screen turning
// "a few opt-in moments" into "the whole page is now reconciled" by accident.
// Over the cap, extra islands are still adopted correctly (never silently
// dropped/broken) but a console.warn fires once per render so the overage is
// visible during development.
//
// FOCUS ISLAND (T-ISL-4, RENDER-ARCH-DECISION's gated tail unit): unlike
// every other island kind, a view never opts a field into this one by
// stamping `data-island="focus"` in its rendered string — that would require
// every text input across ~86 view files to carry island markup just in case
// it happens to be focused on a given render, which is exactly the "row
// lists are NOT islands" over-reach the primitive's discipline rules forbid.
// Instead, harvestIslands/adoptIslands IMPLICITLY treat `doc.activeElement`
// as a synthetic `kind: 'focus'` island when it is a text-entry element
// (INPUT text-like or TEXTAREA — the identical element-shape test app.js's
// `_isTypingContext()` already uses for the TYPE-01 guard, so the two
// mechanisms never disagree about what counts as "a field") sitting inside
// `root` and not already claimed by an explicit `[data-island]` ancestor.
//
// WHY THIS IS SAFE (the "stale hash must not clobber a live caret" guard
// PHASE5-FIXLIST.md's T-ISL-4 row names): the id is derived via
// _stableFocusId() (below) — the id/name cases reuse the exact same static,
// value-independent selector shapes scroll-keeper.js's own
// snapshotFocus/restoreFocus already produce, so "same id" means "same
// logical field", never a coincidental value collision; a real gap in that
// shared selector's coverage (the house `data-field="..."` convention with
// no id/action/name — see _focusPositionPath's doc block for the concrete
// example, the literal OAuth-credential-paste input this unit protects)
// falls back to a DOM position path, ALSO never value-derived. The hash is
// DELIBERATELY the field's stable identity (the id itself), NOT its live
// value/content — an uncontrolled input's rendered `value=` attribute is
// routinely stale relative to what the user actually typed (that is the
// entire reason caret preservation exists), so hashing on live value would
// make "the user changed the text" look like "a mismatch" on almost every
// keystroke and defeat the mechanism by discarding the live node precisely
// when it's most needed. Gating reuse on FIELD IDENTITY instead means: same
// field across this render -> always keep the live node (its value, caret,
// and selection travel with it via node identity, never re-derived from any
// hash comparison); focus moved to a different field or left the render
// entirely -> the parked node is a same-render orphan, discarded like any
// other (R2), and the freshly-rendered string for that different field wins
// untouched (R1 still holds — it was never a candidate for reuse).
//
// DOUBLE-RESTORE GUARD: adoptIslands marks a reused focus island's element
// with a live-only marker (`_saFocusIslandReadopted = true`, never persisted
// to an attribute, so it cannot leak into the rendered string or a snapshot)
// so app.js's belt-and-braces `restoreFocus()` call — which still runs
// unconditionally after adoptIslands per RENDER-ARCH-DECISION's "KEPT, not
// removed" ruling — can detect "the island already restored this field,
// including its caret" and skip re-focusing/re-selecting it, rather than
// both mechanisms racing to call .focus()/.setSelectionRange() on the same
// tick. scroll-keeper.js reads the marker directly as a plain property (no
// import — see wasFocusIslandReadopted() below for the equivalent read-only
// helper this module exports for any OTHER future consumer).
//
// TYPE-01 (app.js's typing-defer guard) is UNCHANGED and still the FIRST
// line of defense — TYPE-01 defers a background render whenever it's been
// MORE than 800ms since the last real dispatch AND focus sits in a text
// field, so most background pushes never reach harvestIslands/adoptIslands
// at all while the user keeps typing (verified live: a pure background push
// with no recent dispatch is correctly deferred indefinitely). This implicit
// island is the SECOND line: belt-and-braces for the WINDOW TYPE-01
// intentionally still allows a render through — within 800ms of a real user
// dispatch elsewhere (e.g. the click that first expanded a secret-key row)
// while the just-revealed field is focused and being typed into (which,
// having no `data-action` of its own, never re-dispatches on its own
// keystrokes). NOTE (corrected after a false hypothesis, live-verified):
// clicking a DIFFERENT sibling control does NOT reproduce this window — a
// real click on any focusable element steals focus per the HTML spec, so
// the previously-focused field is legitimately no longer `doc.activeElement`
// by harvest time and is correctly left to the plain swap (nothing to
// preserve, not a bug).
//
// FOCUS ITSELF IS NOT FREE ON REUNION (verified live in a real Electron
// window, NOT reproducible in the hand-rolled test DOM shim — see
// components/focus-island.js's own header comment for the browser mechanics
// and the fix): detaching a focused element from the document blurs it
// immediately; simply re-inserting the SAME node elsewhere does not restore
// `document.activeElement`. adoptIslands itself still never decides WHO to
// focus — it only reunites the node that WAS already `doc.activeElement` at
// harvest time — but the 'focus' kind's own onAdopt hook (focus-island.js)
// DOES call `.focus()`/`.setSelectionRange()` explicitly on that reunited
// node to undo the detach-induced blur. This does not fight
// snapshotFocus/restoreFocus's contract — restoreFocus() still runs
// unconditionally afterward and simply finds "nothing to do" (via the
// _saFocusIslandReadopted marker) once the island has already restored a
// field.
//
// TESTABILITY: factory-shaped like scroll-keeper.js — pure functions over
// whatever `document`-like object is passed in (or the global `document` when
// omitted), so tests/islands.test.js can exercise it with a minimal hand-rolled
// DOM shim, no jsdom/Electron required.

// ---------------------------------------------------------------------------
// Registered island kinds
// ---------------------------------------------------------------------------

// name -> { onAdopt?(el, info), onDiscard?(el) }
const _kinds = new Map();

// The implicit focus island's synthetic kind name. Never appears as a
// `data-island` attribute in any rendered HTML string (nothing emits it) —
// it exists only as the harvest/adopt registry key and the registerIslandType
// name components/focus-island.js registers its onAdopt/onDiscard hooks
// under.
const FOCUS_KIND = 'focus';

/**
 * Same element-shape test as app.js's `_isTypingContext()` (INPUT text-like
 * or TEXTAREA, excluding SELECT and the non-text INPUT types) — kept as an
 * independent, parameterized copy rather than an app.js import so
 * core/islands.js stays dependency-free of the app shell (factory-testable
 * per the module's own TESTABILITY note above). Any future change to what
 * counts as "a text field" for TYPE-01 should be mirrored here by hand; the
 * two are intentionally the same predicate, not a shared import, because
 * app.js is not something core/* is allowed to import from (that would
 * invert the dependency direction the whole app is built on).
 */
function _isFocusableTextEl(el) {
  if (!el || !el.tagName) return false;
  if (el.tagName === 'SELECT') return false;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName !== 'INPUT') return false;
  const nonText = ['checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color'];
  return !nonText.includes(el.type);
}

/**
 * Best-effort "is `el` a descendant of `root`" check that degrades safely
 * when the DOM shim in play (real DOM or a test fake) doesn't implement
 * `.contains`.
 */
function _rootContains(root, el) {
  if (!root || !el) return false;
  if (typeof root.contains === 'function') {
    try { return root.contains(el); } catch (_) { return false; }
  }
  // Fallback: walk parentNode chain (covers the hand-rolled FakeElement shim
  // used by tests/islands.test.js, which has no .contains method).
  let node = el;
  let guard = 0;
  while (node && guard < 1000) {
    if (node === root) return true;
    node = node.parentNode;
    guard += 1;
  }
  return false;
}

/**
 * True when `el` is already inside a subtree that harvestIslands is about to
 * pluck out as an EXPLICIT island (i.e. `el` or one of its ancestors up to
 * `root` carries `data-island`). An explicitly-islanded field (rare, but
 * possible if a future counter/chart island happens to wrap an input) is
 * fully owned by its own kind's onAdopt — the implicit focus mechanism must
 * never double-harvest the same live node into two parked registry entries.
 */
function _isInsideExplicitIsland(root, el) {
  let node = el ? el.parentNode : null;
  let guard = 0;
  while (node && node !== root && guard < 1000) {
    const hasIsland = node.dataset ? node.dataset.island : (typeof node.getAttribute === 'function' ? node.getAttribute('data-island') : null);
    if (hasIsland) return true;
    node = node.parentNode;
    guard += 1;
  }
  return false;
}

/**
 * Fallback field-identity strategy for the focus island, used ONLY when
 * stableSelectorFor() returns null. This is a real, verified gap:
 * stableSelectorFor's `data-action`/`id`/`name` coverage does not reach the
 * house `data-field="..."` convention used across Settings' text inputs
 * (e.g. the Connections screen's App Services API-key input, OE-U1 —
 * formerly screens/settings/integrations.js —
 * `<input data-field="secret-input" .../>` with NO id, NO data-action, NO
 * name — the literal field the OAuth-credential-paste bug this whole unit
 * exists to protect was reported against). Rather than widen
 * stableSelectorFor()'s shared, heavily-pinned selector contract (which
 * every other restoreFocus() call site also depends on, and would require
 * re-verifying every existing pinned selector-string assertion in
 * render-scroll-preservation.test.js/dropdown-engine.test.js for a change
 * outside this unit's scope), the focus island falls back to a DOM POSITION
 * PATH: the sequence of child indices from `root` down to `el`. This is
 * always available (no markup requirement), deterministic for a like-for-like
 * re-render (same screen, same list of rows, only data values differing —
 * exactly what a background activity/scrape tick produces), and, crucially,
 * NEVER depends on the field's live value (so it can't churn on keystrokes
 * the way a value-baked-in selector would). It intentionally does NOT
 * attempt to be a real CSS selector string — resolved on the fresh side by
 * walking the same path (_resolveFocusByPath), not by a querySelector call.
 *
 * Position-path DOES degrade less gracefully than a markup-derived selector
 * if the row above the field is conditionally rendered (e.g. a banner that
 * only sometimes appears shifts every subsequent sibling index) — this is
 * the same "position-matching can point at the wrong row" caveat
 * RENDER-ARCH-DECISION's own risk register raised about Proposal B's
 * unkeyed-list problem. It is accepted here ONLY as an ORPHAN-SAFE fallback:
 * if the path resolves to an element that ISN'T the same focusable-text
 * shape, adoptIslands' caller-side check (`_isFocusableTextEl(freshFocusEl)`)
 * rejects it and the entry is discarded as an orphan (R2) rather than
 * silently reuniting the live node with a DIFFERENT field's placeholder —
 * the exact "leak an input value to the wrong row" failure mode B's own risk
 * register named is checked for and refused here, not risked.
 */
function _focusPositionPath(root, el) {
  const path = [];
  let node = el;
  let guard = 0;
  while (node && node !== root && node.parentNode && guard < 1000) {
    // node.parentNode.children is a LIVE HTMLCollection in a real DOM, which
    // has NO .indexOf method (only true Arrays do — a real bug this exact
    // line shipped with initially, masked in unit tests because the
    // hand-rolled FakeElement shim uses a plain Array for .children; caught
    // via live Electron verification, not the unit suite — see this unit's
    // memory note). Array.prototype.indexOf.call(...) works for BOTH a real
    // HTMLCollection and a plain Array (the test shim), so this one line
    // covers both without diverging behavior between test and production.
    const kids = node.parentNode.children;
    const idx = kids ? Array.prototype.indexOf.call(kids, node) : -1;
    if (idx < 0) return null; // shim/DOM shape doesn't support indexed access — fail safe, no path
    path.unshift(idx);
    node = node.parentNode;
    guard += 1;
  }
  if (node !== root) return null; // el was never actually inside root
  if (!path.length) return null; // el === root itself — never a real field
  return `#pos:${path.join('.')}`;
}

/**
 * Resolve a `#pos:i.j.k` path (produced by _focusPositionPath) against the
 * FRESH root, returning the element at that exact position or null if the
 * tree is shallower than the path / the shim doesn't support indexed access.
 */
function _resolveFocusByPath(root, path) {
  if (!path || !path.startsWith('#pos:')) return null;
  const indices = path.slice('#pos:'.length).split('.').map((n) => Number(n));
  if (!indices.length || indices.some((n) => !Number.isInteger(n) || n < 0)) return null;
  let node = root;
  for (const idx of indices) {
    if (!node || !node.children || !node.children[idx]) return null;
    node = node.children[idx];
  }
  return node;
}

/**
 * The focus island's field-identity id. NOT a blanket reuse of
 * stableSelectorFor()'s full output — that function's own value-baked-in
 * branch (scroll-keeper.js:229-231: `[data-action="x"][value="y"]`, used
 * there to discriminate same-action SIBLING BUTTONS, e.g. segmented presets)
 * is exactly the thing this island must never key on, since a live text
 * field's value changes on every keystroke and would make the id itself
 * churn (verified failure mode: hashing on that selector made "the user
 * typed a character" look identical to "a different field entirely" —
 * defeating the mechanism by construction).
 *
 * Only the two GENUINELY value-independent stableSelectorFor outputs are
 * trusted here directly (`#id` and `[name="..."]` — both static markup
 * attributes, never derived from live `.value`); every other shape
 * (data-action-alone, the house `data-field="..."` convention Settings uses
 * with no id/action/name — see _focusPositionPath's doc block for the real
 * OAuth-paste-field example — or no identity at all) falls back to the
 * position-path. This keeps the focus island in AGREEMENT with
 * restoreFocus()'s own selector wherever that selector is safe to reuse,
 * while never inheriting its one branch that's unsafe for this purpose.
 */
function _stableFocusId(root, el) {
  const escape = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') ? CSS.escape : (s) => String(s);
  try {
    if (el && el.id) return `#${escape(el.id)}`;
    const name = el && typeof el.getAttribute === 'function' ? el.getAttribute('name') : null;
    if (name) return `[name="${escape(name)}"]`;
  } catch (_) { /* CSS.escape unavailable — fall through to position-path */ }
  return _focusPositionPath(root, el);
}

/**
 * Resolve a focus island's id against the FRESH root — dispatches to
 * root.querySelector for a real selector, or the position-path walker for a
 * `#pos:` fallback id.
 */
function _resolveFreshFocusEl(root, id) {
  if (!id) return null;
  if (id.startsWith('#pos:')) return _resolveFocusByPath(root, id);
  try {
    return typeof root.querySelector === 'function' ? root.querySelector(id) : null;
  } catch (_) {
    return null;
  }
}

/**
 * Register an island kind's lifecycle hooks. Re-registering the same name
 * overwrites the previous registration (last-writer-wins, mirrors
 * registerActions in core/events.js).
 *
 * @param {string} name
 * @param {{ onAdopt?: (el: Element, info: object) => void, onDiscard?: (el: Element) => void }} hooks
 */
export function registerIslandType(name, hooks) {
  if (!name || typeof name !== 'string') return;
  _kinds.set(name, {
    onAdopt: typeof hooks?.onAdopt === 'function' ? hooks.onAdopt : null,
    onDiscard: typeof hooks?.onDiscard === 'function' ? hooks.onDiscard : null,
  });
}

/** Test helper: is a kind registered? */
export function hasIslandType(name) {
  return _kinds.has(name);
}

// ---------------------------------------------------------------------------
// Harvest / adopt registry — module-level so it survives the synchronous gap
// between harvestIslands() and adoptIslands() within one render() call.
//
// 154-7 PER-REGION TOKENS. This used to be ONE parked Map that every harvest
// replaced, which forced app.js's commit pass to pick a SINGLE harvest root
// for the whole render. With disjoint regions (`#sa-route` lives under
// `#sa-chrome`; the overlay hosts under `#sa-overlays`) that single root had
// to widen to their common ancestor `#app` — and harvesting `#app` DETACHES
// islands out of hosts the pass was never going to write, which the adopt
// pass then cannot reunite with any fresh placeholder and discards (R2). A
// focused field in an untouched drawer was destroyed by a render that changed
// nothing about it.
//
// So the registry is now keyed BY TOKEN: app.js opens one harvest per host it
// is actually about to write, scoped to exactly that subtree, and closes each
// with its own adopt. Nothing outside a written subtree is ever detached.
// Each token's registry is consumed (and deleted) by exactly one adopt; an
// unknown or already-consumed token still fails safe by reconciling nothing,
// exactly as the single-slot version did.
// ---------------------------------------------------------------------------

// token -> Map(`${kind}::${id}` -> { el, hash, kind, id })
let _registries = new Map();
let _harvestToken = 0;

// A harvest whose paired adopt never ran (a caller that bailed between the
// two) must not accumulate parked nodes forever. The commit pass opens at most
// one token per writable host — ten today — so this bound is never reached in
// normal operation; it exists so a leak stays bounded rather than unbounded.
const MAX_OPEN_HARVESTS = 32;

const ISLAND_CAP = 24;

function _key(kind, id) {
  return `${kind}::${id}`;
}

function _doc(explicitDoc) {
  return explicitDoc ?? (typeof document !== 'undefined' ? document : null);
}

/**
 * Detach every `[data-island]` root currently in `root` (the OUTGOING DOM,
 * before the innerHTML swap) and park it for the upcoming adoptIslands() call.
 * Must run AFTER any `sa:dd:close-all` cleanup so a currently-open dropdown
 * (already portaled to document.body, never a descendant of #app) is not
 * accidentally harvested — this function only ever looks inside `root`.
 *
 * Detaches (removeChild), never clones — the live node's listeners, playback
 * state, and any in-flight CSS animation travel with it.
 *
 * Also implicitly harvests `doc.activeElement` as a synthetic `focus` island
 * (T-ISL-4) when it is a text-entry element inside `root` that isn't already
 * part of an explicit island subtree — see the FOCUS ISLAND doc block above
 * for the full rationale. `doc` defaults to the global `document`; tests pass
 * a fake explicitly (mirrors scroll-keeper.js's factory shape).
 *
 * @param {Element} root  — the host whose innerHTML is ABOUT to be written,
 *                          BEFORE that write. One harvest per written host
 *                          (154-7): never a common ancestor that also contains
 *                          hosts this pass is leaving alone, because harvesting
 *                          detaches and an untouched host produces no fresh
 *                          placeholder to reunite with.
 * @param {Document} [doc] — defaults to the global document
 * @returns {number} a token to pass to the paired adoptIslands() call. Tokens
 *                   are independent: several may be open at once, one per
 *                   region, and each is consumed by its own adopt.
 */
export function harvestIslands(root, doc) {
  _harvestToken += 1;
  const token = _harvestToken;
  const _parked = new Map();
  _registries.set(token, _parked);
  while (_registries.size > MAX_OPEN_HARVESTS) {
    const oldest = _registries.keys().next().value;
    _registries.delete(oldest);
  }

  if (!root || typeof root.querySelectorAll !== 'function') return token;

  let nodes;
  try {
    nodes = root.querySelectorAll('[data-island]');
  } catch (_) {
    nodes = null;
  }

  const explicitlyHarvested = new Set();
  if (nodes && nodes.length) {
    // Array.from so we can safely mutate (detach) while iterating — some DOM
    // shims return a live NodeList-like collection.
    const list = Array.from(nodes);
    for (const el of list) {
      const kind = el.dataset ? el.dataset.island : el.getAttribute('data-island');
      const id = el.dataset ? el.dataset.islandId : el.getAttribute('data-island-id');
      if (!kind || !id) continue; // no stable id -> cannot be reunited safely, skip (stays in outgoing DOM, discarded with the wipe)
      const hash = el.dataset ? el.dataset.islandHash : el.getAttribute('data-island-hash');
      const k = _key(kind, id);
      // Detach from its current parent (best-effort; the imminent innerHTML
      // wipe would destroy it anyway, but detaching now keeps the node's
      // listeners/state intact for re-insertion rather than relying on the
      // engine to have preserved a node the browser is about to discard).
      try {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
      } catch (_) { /* best-effort */ }
      _parked.set(k, { el, hash: hash ?? null, kind, id });
      explicitlyHarvested.add(el);
    }
  }

  // ── Implicit focus island (T-ISL-4) ──────────────────────────────────────
  // Only when the 'focus' kind is actually registered — components/
  // focus-island.js self-registers it at import time; if that module was
  // never imported (e.g. a narrow test harness), this stays a true no-op,
  // same posture as every other island kind.
  if (_kinds.has(FOCUS_KIND)) {
    try {
      const d = _doc(doc);
      const active = d ? d.activeElement : null;
      if (
        active
        && _isFocusableTextEl(active)
        && _rootContains(root, active)
        && !explicitlyHarvested.has(active)
        && !_isInsideExplicitIsland(root, active)
      ) {
        // Hash = stable FIELD IDENTITY, not the live value — see the FOCUS
        // ISLAND doc block for why (an uncontrolled input's rendered value
        // is routinely stale relative to what the user just typed).
        // MUST be computed BEFORE detaching (position-path fallback needs
        // the still-attached parentNode chain up to `root`).
        const focusId = _stableFocusId(root, active);
        if (focusId) {
          let selStart = null;
          let selEnd = null;
          try {
            if (typeof active.selectionStart === 'number') {
              selStart = active.selectionStart;
              selEnd = typeof active.selectionEnd === 'number' ? active.selectionEnd : active.selectionStart;
            }
          } catch (_) { /* selectionStart unsupported on this input type */ }
          const k = _key(FOCUS_KIND, focusId);
          try {
            if (active.parentNode && typeof active.parentNode.removeChild === 'function') {
              active.parentNode.removeChild(active);
            }
          } catch (_) { /* best-effort */ }
          _parked.set(k, {
            el: active,
            hash: focusId,
            kind: FOCUS_KIND,
            id: focusId,
            selStart,
            selEnd,
          });
        }
      }
    } catch (_) { /* best-effort — never let focus detection break the render */ }
  }

  return token;
}

/**
 * Walk the FRESH DOM (after the innerHTML swap) for `[data-island]`
 * placeholders and reconcile each against the harvested registry from the
 * paired harvestIslands() call (same token).
 *
 * R1 (freshness-hash gate): a hash MISMATCH always keeps the freshly-rendered
 * node — the harvested node is discarded via the kind's onDiscard, never
 * silently reused. A hash MATCH (including "both null", which counts as "no
 * hash provided" and is therefore never treated as a match — see below) keeps
 * the harvested live node in the fresh node's place.
 *
 * A MISSING hash (null/undefined) on the fresh placeholder is deliberately
 * NEVER treated as a match against a parked node, even if the parked node also
 * has no hash — "no hash" means "opt out of freshness comparison", which must
 * degrade to today's default (always fresh, never stale), not to an
 * accidental permanent reuse.
 *
 * R2 (orphan discard): any parked node NOT claimed by a placeholder in the
 * fresh DOM has its kind's onDiscard called, then is left unreferenced.
 *
 * @param {Element} root   — the SAME host its paired harvest was scoped to,
 *                           AFTER that host's innerHTML swap
 * @param {number}  token  — the token returned by the paired harvestIslands()
 */
export function adoptIslands(root, token) {
  const parked = _registries.get(token);
  if (!parked) {
    // Stale/mismatched pairing (a token that was never issued, or one whose
    // adopt already ran) — do not reconcile against a registry that isn't
    // this bracket's. Fail safe: leave the fresh DOM as-is.
    return;
  }
  _registries.delete(token); // this adoption cycle consumes the registry exactly once

  if (!root || typeof root.querySelectorAll !== 'function') return;

  let nodes;
  try {
    nodes = root.querySelectorAll('[data-island]');
  } catch (_) {
    nodes = null;
  }
  const freshList = nodes ? Array.from(nodes) : [];

  if (freshList.length > ISLAND_CAP) {
    try {
      // eslint-disable-next-line no-console
      console.warn(
        `[islands] ${freshList.length} islands in one render exceeds the soft cap of ${ISLAND_CAP}. `
        + 'Row lists are NOT islands — re-check this screen\'s island usage.',
      );
    } catch (_) { /* console unavailable */ }
  }

  const claimed = new Set();

  for (const freshEl of freshList) {
    const kind = freshEl.dataset ? freshEl.dataset.island : freshEl.getAttribute('data-island');
    const id = freshEl.dataset ? freshEl.dataset.islandId : freshEl.getAttribute('data-island-id');
    if (!kind || !id) continue;
    const freshHash = freshEl.dataset ? freshEl.dataset.islandHash : freshEl.getAttribute('data-island-hash');
    const k = _key(kind, id);
    const parkedEntry = parked.get(k);
    const hooks = _kinds.get(kind);

    if (!parkedEntry) {
      // First appearance of this island id this render — nothing to reunite.
      if (hooks && hooks.onAdopt) {
        try { hooks.onAdopt(freshEl, { isNew: true, reused: false }); } catch (_) { /* hook errors must not break render */ }
      }
      continue;
    }

    claimed.add(k);

    // R1: hash gate. A hash match requires BOTH sides to carry a non-null,
    // non-empty hash that are strictly equal — "no hash" never counts as a
    // match, which keeps the safe default (always fresh) when a view opts
    // out of freshness comparison.
    const hasComparableHash = freshHash != null && freshHash !== '' && parkedEntry.hash != null && parkedEntry.hash !== '';
    const hashMatches = hasComparableHash && freshHash === parkedEntry.hash;

    if (hashMatches) {
      // Re-adopt the OLD live node in place of the freshly-parsed one — node
      // identity survives this render untouched (the in-flight tween/caret/
      // media-playback state travels with it). Because the hash matched, the
      // fresh string was going to render identical content anyway, so no
      // honesty is lost by preferring the live node.
      try {
        if (freshEl.parentNode && typeof freshEl.parentNode.replaceChild === 'function') {
          freshEl.parentNode.replaceChild(parkedEntry.el, freshEl);
        } else if (typeof freshEl.replaceWith === 'function') {
          freshEl.replaceWith(parkedEntry.el);
        }
      } catch (_) { /* best-effort; fall through leaving the fresh node in place */ }
      if (hooks && hooks.onAdopt) {
        try { hooks.onAdopt(parkedEntry.el, { isNew: false, reused: true }); } catch (_) { /* swallow */ }
      }
    } else {
      // R1: mismatch (or no comparable hash) -> the freshly-rendered node
      // ALWAYS wins. The parked node is never reinserted here.
      if (hooks && hooks.onAdopt) {
        try {
          hooks.onAdopt(freshEl, { isNew: false, reused: false, previousEl: parkedEntry.el });
        } catch (_) { /* swallow */ }
      }
    }
  }

  // ── Implicit focus island (T-ISL-4) reconciliation ───────────────────────
  // The parked focus entry (if any) has NO `[data-island]` placeholder in the
  // fresh DOM to match against — unlike explicit islands, no view emits one.
  // Instead, resolve the SAME stable field-identity id (_stableFocusId's
  // selector-or-position-path) against the fresh tree. An id match IS the
  // hash match here (id and hash are both this same identity string — see
  // harvestIslands' doc block): "same field exists in the fresh render" is
  // the only signal needed, because the field's live value/caret travel with
  // the node itself, never through a value-based hash compare.
  const focusEntry = [...parked.values()].find((e) => e.kind === FOCUS_KIND);
  if (focusEntry) {
    const focusHooks = _kinds.get(FOCUS_KIND);
    let freshFocusEl = null;
    try {
      freshFocusEl = _resolveFreshFocusEl(root, focusEntry.id);
    } catch (_) { freshFocusEl = null; }

    // Extra guard the position-path fallback's own doc block names: even a
    // resolved element must have the SAME focusable-text shape before it's
    // trusted as "the same field" — refuses the "leak an input value to the
    // wrong row" failure mode outright rather than risking it.
    if (freshFocusEl && _isFocusableTextEl(freshFocusEl)) {
      // Same field still rendered this cycle -> re-adopt the LIVE node
      // (value, caret, selection, listeners all travel with it) in place of
      // the freshly-parsed one. R1's "mismatch always wins" doesn't apply
      // here by design (see doc block) — field-identity match is itself the
      // full freshness signal for this kind.
      try {
        if (freshFocusEl.parentNode && typeof freshFocusEl.parentNode.replaceChild === 'function') {
          freshFocusEl.parentNode.replaceChild(focusEntry.el, freshFocusEl);
        } else if (typeof freshFocusEl.replaceWith === 'function') {
          freshFocusEl.replaceWith(focusEntry.el);
        }
        claimed.add(_key(FOCUS_KIND, focusEntry.id));
        // Live-only marker (never a DOM attribute -> never serialized, never
        // leaks into a rendered string) so app.js's belt-and-braces
        // restoreFocus() can detect-and-skip a field the island already
        // restored, instead of both mechanisms racing to re-focus it.
        try { focusEntry.el._saFocusIslandReadopted = true; } catch (_) { /* frozen/sealed shim, ignore */ }
        if (focusHooks && focusHooks.onAdopt) {
          try {
            focusHooks.onAdopt(focusEntry.el, {
              isNew: false,
              reused: true,
              selStart: focusEntry.selStart,
              selEnd: focusEntry.selEnd,
            });
          } catch (_) { /* swallow */ }
        }
      } catch (_) {
        // Reinsertion failed (unexpected shim/DOM shape) — fail safe by
        // leaving the freshly-rendered node in place untouched; the
        // belt-and-braces restoreFocus() fallback in app.js still runs.
        if (focusHooks && focusHooks.onDiscard) {
          try { focusHooks.onDiscard(focusEntry.el); } catch (_) { /* swallow */ }
        }
      }
    } else {
      // The field that was focused no longer exists in the fresh render
      // (route changed, the field was removed/hidden by a filter, etc.) —
      // a genuine orphan. Release it like any other discarded island.
      if (focusHooks && focusHooks.onDiscard) {
        try { focusHooks.onDiscard(focusEntry.el); } catch (_) { /* swallow */ }
      }
    }
  }

  // R2: orphan discard — any parked island not claimed by a fresh placeholder
  // this render is gone from the new screen (navigated away, row removed,
  // filtered out, etc.). Fire onDiscard so a kind can release resources
  // (pause media, clear a running tween interval) rather than leaking.
  for (const [k, entry] of parked) {
    if (claimed.has(k)) continue;
    if (entry.kind === FOCUS_KIND) continue; // already handled above (its own discard/adopt path)
    const hooks = _kinds.get(entry.kind);
    if (hooks && hooks.onDiscard) {
      try { hooks.onDiscard(entry.el); } catch (_) { /* swallow */ }
    }
  }
}

/**
 * Read-only check: was this exact element JUST re-adopted as a focus island
 * this render? When true, a caller should skip re-focusing/re-selecting it —
 * the island already preserved the live node (value, caret, selection) via
 * node identity, so a second .focus()/.setSelectionRange() call is redundant
 * at best and, worse, could reset a selection direction or scroll the field
 * into view a second time. The marker is a live-only property (never a DOM
 * attribute), so it can never leak into a rendered HTML string or persist
 * across a genuine navigation.
 *
 * scroll-keeper.js's restoreFocus() (app.js's belt-and-braces caller)
 * intentionally reads the underlying `_saFocusIslandReadopted` property
 * directly rather than importing this function — core/scroll-keeper.js and
 * core/islands.js are both deliberately dependency-free of EACH OTHER (see
 * this module's own TESTABILITY note), so a plain property read keeps that
 * invariant rather than introducing a one-directional coupling for a single
 * boolean check. This exported function is the equivalent read-only API for
 * any OTHER consumer (tests, or a future non-scroll-keeper caller) that
 * wants the check without reaching into the private property name.
 *
 * @param {Element} el
 * @returns {boolean}
 */
export function wasFocusIslandReadopted(el) {
  return !!(el && el._saFocusIslandReadopted === true);
}

/**
 * Test helper: reset all module-level state (parked registry, harvest token,
 * registered kinds). Not called in production.
 */
export function resetForTest() {
  _registries = new Map();
  _harvestToken = 0;
  _kinds.clear();
}
