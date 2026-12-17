// core/dev-switch.js — THE one dev switch (overnight-shell unit 9, §3.2).
//
// WHY A MODULE (mirrors core/nav-index.js / core/compare-set.js's rationale):
// before this file, exactly one adapter had a fixture switch —
// adapters/audience-activity-adapter.js's private `_fixturesRequested(opts)`
// (opts.fixtures primary, `?fixtures=1` secondary). Unit 9 adds four more
// fixture-backed surfaces; forking that helper five times would guarantee the
// five drift apart. This module GENERALIZES it — same posture, same
// try/catch-guarded, never-throws contract — so there is exactly ONE switch
// implementation in the renderer. `audience-activity-adapter.js` now calls
// `devFlag('fixtures', opts)` and its behavior is unchanged.
//
// THE localStorage LEG (Q-U9-3 — logged as an OPEN-QUESTION, NOT ratified):
// the Electron main process loads the renderer with `loadFile(...)` and no
// query string (electron/main.js — a protected zone this unit must not
// touch), so a query-string-only switch is UNREACHABLE from the smoke
// harness: every fixture/dev state would go unphotographed and the pixel gate
// would have nothing to judge. A localStorage key the harness can set with
// `page.evaluate` + `page.reload()` is the only sanctioned-scope mechanism
// that makes those states reviewable. It adds no IPC, no `window.api.*`, no
// main-process change, and it mirrors the existing helper's "explicit opts
// primary, ambient switch secondary" ordering.
//
// Reads are ALWAYS try/catch-guarded and return the honest default under
// node:test (no `window`, no `localStorage`) — the existing helper's exact
// posture. A dev switch may never be the reason a render throws.
//
// Naming contract: the ambient legs for `devFlag(name)` are the query param
// `?<name>=1|true` and the localStorage key `sa_dev_<name>`. Nothing here
// reads or writes any OTHER sa_* key, and nothing here is ever persisted BY
// this module — it only reads what a developer (or the smoke harness) set.

// The localStorage key a given flag name reads. Exported so the smoke
// harness and tests name the key through this module instead of hardcoding
// the string in two places.
export function devFlagKey(name) {
  return `sa_dev_${String(name || '')}`;
}

export const DEV_SCREEN_KEY = 'sa_dev_screen';

// The dev-only screen ids (unit 9 bucket O; 'kit' added by 1.9 Plan B Task 6,
// the kit page, screens/kit/). Kept here — beside the reader — so
// state/index.js's DEV_ONLY_ROUTES and this function can never disagree about
// what counts as a dev screen.
// KEPT (1.6 W3 reachability audit): 'login' is a dev-only preview route with no
// production entry point, by design.
export const DEV_SCREENS = Object.freeze(['login', 'onboarding', 'kit']);

function _queryValue(name) {
  try {
    if (typeof window !== 'undefined' && window.location && typeof window.location.search === 'string') {
      return new URLSearchParams(window.location.search).get(name);
    }
  } catch (_) {
    // Non-browser environment (node:test) or a malformed query string — the
    // honest default is "not set", never a thrown adapter.
  }
  return null;
}

function _storageValue(key) {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem(key);
    }
  } catch (_) {
    // Storage disabled/quota-errored/absent — same honest default.
  }
  return null;
}

/**
 * devFlag(name, opts) → boolean
 *
 * True when ANY of, in priority order:
 *   1. `opts[name]` is truthy — the explicit, test-friendly form every
 *      call-site can pass deterministically. (Truthy, not `=== true`: this is
 *      byte-identical to the audience-activity-adapter helper this
 *      generalizes, whose contract callers already depend on.)
 *   2. `?<name>=1` / `?<name>=true` on window.location.search — the dev
 *      convenience an engineer can flip from the URL bar.
 *   3. localStorage `sa_dev_<name>` === '1' — the harness leg (Q-U9-3).
 *
 * Never throws. Returns false in every environment where none of the three
 * is available.
 */
export function devFlag(name, opts) {
  if (!name) return false;
  if (opts && opts[name]) return true;
  const q = _queryValue(name);
  if (q === '1' || q === 'true') return true;
  return _storageValue(devFlagKey(name)) === '1';
}

/**
 * devScreen() → 'login' | 'onboarding' | 'kit' | null
 *
 * The dev-only boot screen override, from `?screen=login|onboarding|kit` first,
 * then localStorage `sa_dev_screen`. Any other value (including a typo, a
 * real route id, or a hostile string) returns null — this function can only
 * ever name one of DEV_SCREENS, so it can never strand a boot on an
 * unregistered route.
 */
export function devScreen() {
  const fromQuery = _queryValue('screen');
  if (DEV_SCREENS.includes(fromQuery)) return fromQuery;
  const fromStorage = _storageValue(DEV_SCREEN_KEY);
  if (DEV_SCREENS.includes(fromStorage)) return fromStorage;
  return null;
}
