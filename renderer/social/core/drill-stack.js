// U1.1 (audit F-00): the ONE retired-route Set, from the pure zero-import
// module that exists precisely so this file can consult it without giving up
// its own dependency-free posture (router/index.js re-exports the same names,
// but importing it here would drag the app state singleton into the three
// Music views that import this module for `releaseDeepLinkHref`).
import { RETIRED_ROUTES } from './retired-routes.js';

// renderer/social/core/drill-stack.js — W-INT-1 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 2, §7 W-INT-1). The DRILL verb's state machine: a breadcrumbed,
// deep-linkable descent stack (`total → platform → entity → event → point`).
//
// WHY A MODULE (mirrors core/scroll-keeper.js's rationale verbatim): the stack
// is a small, pure data structure with a serialization contract a test must be
// able to exercise without booting Electron or a DOM. Kept factory-shaped
// (exported functions over a plain array you pass in, not a hidden singleton)
// so `adapters/drill.js` and any future consumer can unit-test push/pop/hash
// round-trips directly.
//
// THE MODEL:
//   A frame is `{ level, label, route, section, sectionKey, bypassNavigate,
//   seed, anchorId }`:
//     level    — one of LEVELS below ('total'|'platform'|'entity'|'event'|'point').
//                Purely descriptive metadata for the breadcrumb chip; the stack
//                itself never enforces level ORDER (a caller may jump straight
//                from 'total' to 'event' — e.g. a surge card — DRILL doesn't
//                require passing through every level, only that levels are
//                labeled honestly for the breadcrumb's own legend/tooltip).
//     label    — display text for the breadcrumb chip (already plain text;
//                the RENDERER escapes it, this module never touches the DOM).
//     route    — the destination route (post-redirect target the caller
//                already resolved, e.g. 'explore'/'data'/'music').
//     section  — optional sub-navigation id on that route (settingsSection /
//                dataSection / musicSection / exploreMode / timelineView —
//                mirrors router/index.js's REHOMED_SECTIONS "companion" shape).
//     sectionKey — optional: WHICH ctx field `section` writes to when
//                bypassNavigate is true (e.g. 'musicSection' for the
//                conditional Release pill). Only meaningful alongside
//                bypassNavigate — the non-bypass path routes section through
//                navigateTo's own REHOMED_SECTIONS-shaped afterClear instead
//                (see adapters/drill.js).
//     bypassNavigate — optional bool: true when this frame was pushed via the
//                "conditional pill, not a real route change" path (mirrors
//                screens/music/release/handlers.js's openRelease() — no
//                REHOMED_ROUTES redirect, no clear block). Carried so
//                re-activating this frame later (a breadcrumb click) can
//                reconstruct the SAME navigation shape rather than guessing.
//     seed     — optional plain-object bag of extra ctx keys the destination
//                needs (exploreConfig, currentReleaseId, etc.) — OPAQUE to this
//                module; adapters/drill.js is the only thing that interprets it.
//     anchorId — optional stable id for the exact datum drilled into (a release
//                id, a post id, a platform key) — carried so a future re-open
//                of this exact frame (e.g. clicking its breadcrumb chip again)
//                can re-select the same child, and so the hash round-trip is
//                lossless for deep-linking.
//
// The stack itself never talks to `state`/`ctx`, IPC, or the DOM — it is pure
// data-in, data-out, exactly like scroll-keeper's `_scrollByRoute` Map, just
// exposed as explicit functions over a plain array rather than module-level
// mutable state, since the caller (adapters/drill.js) already owns the one
// shared `ctx.drillStack` array and this module only computes NEW arrays from
// OLD ones (rule 3, CLAUDE.md/app.js house style: "state.x = {...}", never a
// mutate-in-place — the same posture extends to array state here).

// Nested predicate order for display metadata (breadcrumb legend / a future
// dense-screen granularity hint) — NOT an enforced transition order (see the
// module doc-comment above: a caller may skip levels).
export const LEVELS = ['total', 'platform', 'entity', 'event', 'point'];

export function isValidLevel(level) {
  return LEVELS.includes(level);
}

/**
 * Push a new frame onto the stack. Returns a NEW array (immutable-style
 * mutation, house rule 3) — never mutates `stack` in place.
 *
 * @param {Array} stack — the current breadcrumb stack (array of frames).
 * @param {object} frame — { level, label, route, section, seed, anchorId }.
 *   `level`/`label`/`route` are required (a frame missing any of the three is
 *   dropped silently — never throws, matches the honest-omission posture the
 *   rest of the grammar uses for malformed input, e.g. explore/handlers.js:652).
 *
 *   U1.1 (audit F-00, verifier send-back): a frame naming a RETIRED route is
 *   dropped by the SAME silent rule, and this is the layer that matters most,
 *   because `deserializeStack` below builds every hash-restored stack through
 *   this function — so a crafted `#/…?drill=[…{"route":"data",
 *   "bypassNavigate":true,"sectionKey":"dataSection"}…]` deep link can no
 *   longer plant a retired frame in state.drillStack at all. A frame that never
 *   ENTERS the stack cannot later be turned into a navigation by a breadcrumb
 *   click, cannot render a chip advertising a dead destination, and cannot be
 *   re-serialized back into a shared link. adapters/drill.js guards the two
 *   bypassNavigate branches as well (defense in depth — that layer catches a
 *   caller who hand-builds a frame instead of going through pushFrame).
 * @returns {Array} the new stack.
 */
export function pushFrame(stack, frame) {
  const cur = Array.isArray(stack) ? stack : [];
  if (!frame || typeof frame !== 'object') return cur;
  const { level, label, route } = frame;
  if (!isValidLevel(level) || !label || !route) return cur;
  if (RETIRED_ROUTES.has(route)) return cur;
  const clean = {
    level,
    label: String(label),
    route: String(route),
    section: frame.section != null ? String(frame.section) : null,
    sectionKey: frame.sectionKey != null ? String(frame.sectionKey) : null,
    bypassNavigate: frame.bypassNavigate === true,
    seed: frame.seed && typeof frame.seed === 'object' ? { ...frame.seed } : null,
    anchorId: frame.anchorId != null ? String(frame.anchorId) : null,
  };
  return [...cur, clean];
}

/**
 * Ascend one level (pop the last frame). Returns a NEW array.
 * No-op-safe on an empty stack (returns the same empty shape, never throws).
 *
 * @param {Array} stack
 * @returns {Array}
 */
export function popFrame(stack) {
  const cur = Array.isArray(stack) ? stack : [];
  if (cur.length === 0) return cur;
  return cur.slice(0, -1);
}

/**
 * Ascend to (and including) the frame at `index` — i.e. clicking the Nth
 * breadcrumb chip truncates everything after it. Returns a NEW array.
 * Out-of-range index is a safe no-op (returns the stack unchanged rather than
 * throwing — mirrors restoreFocus's "silently no-op on a vanished element"
 * posture in scroll-keeper.js).
 *
 * @param {Array} stack
 * @param {number} index
 * @returns {Array}
 */
export function truncateTo(stack, index) {
  const cur = Array.isArray(stack) ? stack : [];
  if (!Number.isInteger(index) || index < 0 || index >= cur.length) return cur;
  return cur.slice(0, index + 1);
}

/** Clear the entire stack. Returns a fresh empty array. */
export function clearStack() {
  return [];
}

/** The current (deepest) frame, or null when the stack is empty. */
export function currentFrame(stack) {
  const cur = Array.isArray(stack) ? stack : [];
  return cur.length ? cur[cur.length - 1] : null;
}

// ---------------------------------------------------------------------------
// URL-hash serialization (deep links) — R5/G8 determinism discipline:
// the SAME stack always serializes to the SAME string (no counters, no
// insertion-order-sensitive object key iteration beyond a fixed field list —
// mirrors dropdown.js's _deriveIdBase precedent: sorted/fixed-shape input,
// pure function of the value, nothing else).
// ---------------------------------------------------------------------------

// Fixed, ordered field list for a frame's serialized shape — the SAME order
// every time (never `Object.keys(frame)`, which is insertion-order-dependent
// and would make two logically-identical frames built via different code
// paths hash differently). This is the determinism guarantee W-INT verification
// item 8 (INTERACTION-SPEC.md §9) requires of the drill-stack hash.
function _frameToPlain(frame) {
  return {
    level: frame.level,
    label: frame.label,
    route: frame.route,
    section: frame.section ?? null,
    sectionKey: frame.sectionKey ?? null,
    bypassNavigate: frame.bypassNavigate === true,
    seed: frame.seed ?? null,
    anchorId: frame.anchorId ?? null,
  };
}

/**
 * Serialize a stack to a URL-hash-safe string — avoids fighting `&`/`=`/`?`
 * inside labels or seed values against the existing `#/route?key=val&key=val`
 * grammar `_parseHashParams`/`_applyHashParams` already parse in app.js; this
 * module plugs INTO that grammar as one more `key=val` pair, e.g.
 * `#/music?drill=<encoded>`, rather than inventing a new hash format.
 *
 * Uses `encodeURIComponent` over the JSON (not raw base64/btoa) so it stays
 * plain-ASCII-safe without a global `btoa` dependency (unavailable in a
 * Node test environment without a DOM). Returns the value ready to write
 * DIRECTLY into `window.location.hash` (e.g. `#/music?drill=${serializeStack(...)}`)
 * — round-trips through `deserializeStack` either directly (a raw, still-
 * encoded hash substring) or via `_parseHashParams`'s own query-string parser
 * (which ALREADY calls `decodeURIComponent` on every param value once, same
 * as it does for `platform`/`sort`/etc — see the module doc-comment on
 * `deserializeStack` below for why accepting BOTH shapes matters).
 *
 * @param {Array} stack
 * @returns {string} — '' for an empty/invalid stack (never emits an empty
 *   `drill=` param — the caller should omit the key entirely, matching the
 *   existing convention that absent hash params are simply not appended).
 */
export function serializeStack(stack) {
  const cur = Array.isArray(stack) ? stack : [];
  if (!cur.length) return '';
  try {
    const plain = cur.map(_frameToPlain);
    return encodeURIComponent(JSON.stringify(plain));
  } catch (_) {
    // Non-serializable seed (e.g. a circular ref some future caller passes) —
    // honest degrade to "no deep link" rather than throwing and breaking
    // navigation entirely.
    return '';
  }
}

// W-INTERACT-FIX-2 (send-back Bug 1): a real, reload-safe `href` for a
// release-detail drill-in anchor. The 5 `data-action="open-release"` sites
// (catalog-cards.js, catalog/view.js ×3, release/view.js) are genuine `<a>`
// elements (not `<button>`s like open-post-detail/today-open-mover) so users
// can middle-click/open-in-new-tab/copy-link — which means their `href` is
// load-bearing, not decorative. It had been hardcoded to the legacy
// `#/discography/${id}` PATH-SEGMENT shape, which `_applyHashParams`
// (app.js) never understood (the route string it extracts is the WHOLE
// pre-`?` segment, i.e. the literal `discography/<id>`, not a registered
// route) — a real click "worked" only because `drillTo()`'s `_syncHash`
// (adapters/drill.js) overwrites the hash via `history.replaceState`
// immediately after the click-driven `openRelease()` handler runs, racing
// ahead of the browser's own default anchor navigation. A reload (or a
// paste-this-link / open-in-new-tab, which never runs the click handler at
// all) exposed the raw broken href, landing on the default route instead of
// the release.
//
// This builds the SAME single-frame stack shape `openRelease()` pushes via
// `drillTo(ctx, { level:'entity', label:'Release', route:'music',
// section:'release', sectionKey:'musicSection', bypassNavigate:true,
// anchorId:releaseId, seed:{ currentReleaseId: releaseId } })`, serialized
// through the exact same `serializeStack` this module already exports — so
// the href a view renders and the hash a live click produces are BYTE-
// IDENTICAL for a fresh (empty) starting stack, and `_applyHashParams`'s own
// `bypassNavigate` branch (app.js) restores `state.musicSection='release'` +
// `state.currentReleaseId` on load exactly as a live drill would.
//
// Pure string math — no DOM, no ctx, safe to call from a view (views import
// only lib.js/icons.js/components/adapters, never app.js/handlers, but this
// module has always been DOM-free/ctx-free, so it's a legitimate view import
// alongside the existing pure helpers in lib.js).
//
// @param {string} releaseId
// @returns {string} — e.g. '#/music?drill=%5B%7B...%7D%5D'. Never throws;
//   an empty/invalid releaseId degrades to the plain '#/music' route (an
//   honest "open Music" link rather than a malformed href).
export function releaseDeepLinkHref(releaseId) {
  const id = releaseId != null ? String(releaseId) : '';
  if (!id) return '#/music';
  const stack = pushFrame([], {
    level: 'entity',
    label: 'Release',
    route: 'music',
    section: 'release',
    sectionKey: 'musicSection',
    bypassNavigate: true,
    anchorId: id,
    seed: { currentReleaseId: id },
  });
  const encoded = serializeStack(stack);
  return encoded ? `#/music?drill=${encoded}` : '#/music';
}

/**
 * Parse a serialized stack string back into a stack array. Never throws —
 * malformed/foreign input degrades to an empty stack (the honest-omission
 * posture, same as explore/handlers.js's `data-prov-map` parse-or-omit
 * at :652).
 *
 * Accepts EITHER shape of input, since this has two real call paths:
 *   1. The boot path (app.js's `_applyHashParams`): `params.drill` comes out
 *      of `_parseHashParams`'s query-string loop, which already ran
 *      `decodeURIComponent` on it once (identical treatment to every other
 *      param) — so by the time it reaches here it's a PLAIN JSON string, not
 *      still URI-encoded. Decoding it again would corrupt any legitimate `%`
 *      byte inside a label/seed value.
 *   2. A caller exercising this module directly (e.g. a unit test, or a
 *      future "copy deep link" affordance reading `location.hash` itself
 *      without going through `_parseHashParams`) may pass the RAW,
 *      still-`encodeURIComponent`-encoded substring `serializeStack` produced.
 * Tries a direct `JSON.parse` first (handles shape 1, the real production
 * path); only falls back to `decodeURIComponent` + `JSON.parse` if that
 * throws (handles shape 2). Never double-decodes shape 1's already-plain text.
 *
 * @param {string|null|undefined} raw
 * @returns {Array}
 */
export function deserializeStack(raw) {
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    try {
      parsed = JSON.parse(decodeURIComponent(raw));
    } catch (_e) {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  let stack = [];
  for (const frame of parsed) {
    stack = pushFrame(stack, frame);
  }
  return stack;
}
