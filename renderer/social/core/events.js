// core/events.js — the action registry for the strangler refactor.
//
// As screens migrate to screens/<name>/handlers.js, each registers its
// `data-action` handlers here via `registerActions({ action: fn })`. The
// central dispatcher in app.js consults this registry FIRST and, if a handler
// is registered for the fired action, calls it; otherwise it falls through to
// the existing in-app switch unchanged. This lets screens move out of the
// monolith one at a time without a second render path or a forked dispatcher.
//
// Handler signature (matches the dispatcher's plumbing):
//   async (target, ctx, eventType, event) => { … }
//   - target:    the resolved `[data-action]` element (event.target.closest)
//   - ctx:       the shared app context (provided by app.js's dispatch)
//   - eventType: 'click' | 'input' | 'change' (event-type gating must survive)
//   - event:     the raw DOM Event
//
// Pure data structure + lookups, no DOM, no render. Browser-safe ESM (no Node).

const _actions = new Map();

// W-INTERACT-FIX-2 (send-back Bug 2): route-scoped registrations, for the
// rare case where the SAME action name is legitimately owned by more than
// one screen with genuinely different dataset contracts. `compare-pin` is
// exactly this — INTERACTION-SPEC.md §1.1/§1.9 mandates ONE learnable verb
// name app-wide ("glyph ⇒ PINNABLE" is the same affordance everywhere), so
// the markup must keep emitting the single `data-action="compare-pin"`
// string on Music/Explore/Timeline alike — but each screen's button carries
// a DIFFERENT dataset shape (Music: data-release-id; Explore:
// data-series-ref; Timeline: data-lane-id+data-event-ref), so a single flat
// Map keyed only by action name silently let whichever screen's index.js
// happened to import LAST (screens/index.js's static import order — Music
// is last) win GLOBALLY, permanently shadowing the other two screens'
// handlers for every click on their own pin buttons (their own dataset
// guards then no-op silently, since e.g. Music's handler reads
// `target.dataset.releaseId`, which Explore's button never sets). This was
// invisible to every existing compare-*-screen test because each test file
// calls `actions['compare-pin']` directly against its OWN screen's local
// `actions` object, never through the merged `_actions` registry — the
// collision only manifests via the real `dispatch()` path in app.js.
//
// The fix: a screen with a genuinely route-specific handler for an
// otherwise-global action name registers via `registerRouteActions(route,
// {...})` instead of the flat `registerActions({...})`. `getRegisteredAction`
// checks the (route, action) pair FIRST when a route is supplied, falling
// back to the flat global map — so an action registered only globally (the
// overwhelming majority) is completely unaffected, and only the specific
// action names a screen opts into route-scoping ever consult this second
// map. This does NOT replace registerActions for anything else; it is
// additive, narrowly-scoped opt-in for exactly this class of bug.
const _routeActions = new Map(); // `${route}::${action}` -> handler

// Merge an object of { actionName: handler } into the registry. Later
// registrations override earlier ones for the same action name, so a screen can
// re-register on hot paths without duplicating. Non-function values are
// ignored defensively. Returns the count of handlers registered.
export function registerActions(mapObject) {
  if (!mapObject || typeof mapObject !== 'object') return 0;
  let n = 0;
  for (const [action, fn] of Object.entries(mapObject)) {
    if (typeof fn !== 'function') continue;
    _actions.set(action, fn);
    n += 1;
  }
  return n;
}

// Merge an object of { actionName: handler } into the route-scoped registry
// for exactly this `route`. Same override/ignore semantics as
// registerActions(). Returns the count of handlers registered.
export function registerRouteActions(route, mapObject) {
  if (!route || !mapObject || typeof mapObject !== 'object') return 0;
  let n = 0;
  for (const [action, fn] of Object.entries(mapObject)) {
    if (typeof fn !== 'function') continue;
    _routeActions.set(`${route}::${action}`, fn);
    n += 1;
  }
  return n;
}

// Look up the handler registered for an action name, or undefined if none.
// When `route` is supplied, a route-scoped registration for that exact
// (route, action) pair takes priority over the flat global map — this is
// the ONLY precedence rule the dispatcher needs to know about; everything
// else behaves exactly as before (a bare `getRegisteredAction(action)` call
// with no route, e.g. any pre-existing test, is unaffected byte-for-byte).
export function getRegisteredAction(action, route) {
  if (!action) return undefined;
  if (route) {
    const scoped = _routeActions.get(`${route}::${action}`);
    if (scoped) return scoped;
  }
  return _actions.get(action);
}

// Test/diagnostic helper: whether any handler is registered for an action —
// either globally or under ANY route-scoped registration (so a global-only
// invariant check like interaction-contract.test.js's "compare-pin must be
// registered for PINNABLE to mean anything anywhere" still passes once an
// action moves entirely to route scoping, e.g. compare-pin itself, which
// after this fix has NO global entry at all, only three route-scoped ones).
export function hasRegisteredAction(action) {
  if (_actions.has(action)) return true;
  for (const key of _routeActions.keys()) {
    if (key.endsWith(`::${action}`)) return true;
  }
  return false;
}

// Test helper: clear the registry. Not used in app code.
export function _clearActions() {
  _actions.clear();
  _routeActions.clear();
}
