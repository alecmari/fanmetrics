// core/screens.js — the SCREEN REGISTRY for the 3.5 rewire.
//
// As screens migrate to screens/<name>/, each registers its render + route
// loader here via `registerScreen(route, { render, load, renderSection })`.
// The shell (app.js) consults this registry FIRST in both renderBody() and
// loadRouteData(); if a screen is registered for the live route it owns the
// render + load for that route. Otherwise the shell falls through to the legacy
// switch/branches unchanged. This lets new screens be PURE ADDITIONS — a new
// screen is wired by adding its registerScreen() call (via screens/index.js),
// with NO edits to app.js.
//
// Contracts:
//   render(state, ctx)  → returns the HTML string for the route. Receives the
//                         ONE shared `state` object plus the centrally-built
//                         `ctx` (from app.js buildCtx). There is still ONE
//                         render()/buildCtx() — registered screens render INTO
//                         that single path, never a second one.
//   load(state)         → async; populates `state` for the route. Mutates the
//                         ONE shared `state` reference (REWIRE rule 1). The
//                         shell's loadRouteData preamble (null other routes'
//                         VMs + lazy personaOptions for social routes) still
//                         runs before this is called.
//   overlays(state, ctx) → optional; THE ROUTE-OVERLAY SLOT (S9 final-QA P1-1/
//                         P1-2). Returns the HTML string for any viewport-docked
//                         surface this screen owns — a slide-over, a scrimmed
//                         catalog, a picker. Called ONCE per render, straight
//                         after this screen's own render(state, ctx), with the
//                         SAME shared ctx, so it may read every ctx.* mirror
//                         that render just left in place. Pure — no fetch, no
//                         throw, no DOM.
//
//                         WHY IT EXISTS. (w1d 2026-09-25: the workbench wrapper
//                         below is REMOVED from app.js — DESIGN-1.6 §2.1 — but
//                         the overlay layer stays the one right home for a
//                         viewport-docked surface.) `app.js`'s former
//                         wrapper wrapped every routed body in
//                         `.route-workbench__content`, `position:relative;
//                         z-index:1` — a STACKING CONTEXT. Anything emitted from `render()` is sealed
//                         inside it, so no z-index a screen writes can ever beat
//                         the chrome (`header.tb`, z 60) that lives in the root
//                         context. Two overlays learned this the expensive way:
//                         the Report Edit-sections catalog (tied at 60, so its
//                         ✕ was unreachable) and the Compare picker (raised to
//                         230/240 and STILL losing, because the trapped context
//                         is capped at 1 whatever its children claim).
//
//                         A string returned from `overlays()` is mounted by
//                         app.js as a SIBLING of the shell at `#app` root —
//                         the same posture the Activity panel, the artist
//                         drawer, the compare tray, Meeting Mode and the
//                         cheat-sheet already have — inside `.route-overlays`,
//                         the one fixed layer that owns the rung. A surface
//                         mounted there needs NO z-index of its own: the layer
//                         is already above chrome. That is the point — the NEXT
//                         overlay is correct by default, with no per-surface
//                         z whack-a-mole.
//   renderSection(...)  → optional; for settings sub-section dispatch. Stored
//                         verbatim so a future settings registration can use it.
//   subbar(ctx)         → optional; overnight-shell unit 2 (TASK 2B). Returns
//                         { segments:[{id,label,active}], meta:'' } | null for
//                         the topbar's Zone 2 slot (layout/shell.js's
//                         renderSubbar). Called with the shared ctx AFTER this
//                         screen's own render(state, ctx) has run for the same
//                         pass, so it may read any ctx.* field this screen's
//                         render already mirrors. Pure — no fetch, no throw.
//
// Seam E3 (PHASE2-PLAN D-2.1-3) additions:
//   ctxKeys    → optional array of ctx property names this screen's
//                view/handlers read (beyond the GLOBAL_CTX_KEYS every screen
//                may read — see ctx/build-ctx.js). Purely declarative metadata;
//                enforced at TEST time by tests/screen-ctx-contract.test.js via
//                a throwing Proxy, not at runtime. An over-declared key is
//                harmless; a missed key fails that test.
//   stateInit  → optional object of { stateKey: initialValue } this screen
//                lazily creates on first interaction. Seeded into the shared
//                state object at boot (see renderer/social/app.js's boot
//                seeding hook) so every screen's state keys exist from the
//                first render — formalizing what used to be ad hoc
//                `if (state.x === undefined) state.x = …` lazy-init sites in
//                each screen's handlers.js.
//
// Pure data structure + lookups, no DOM, no render. Browser-safe ESM (no Node).

const _screens = new Map();

// Merge a screen registration into the registry, keyed by route. Later
// registrations override earlier ones for the same route (idempotent re-import
// safe). Ignores falsy/invalid input defensively. Returns the registry entry.
export function registerScreen(route, def) {
  if (!route || typeof route !== 'string') return undefined;
  if (!def || typeof def !== 'object') return undefined;
  const entry = {
    render: typeof def.render === 'function' ? def.render : undefined,
    // S9 final-QA P1-1/P1-2 — the route-overlay slot. See the contract block at
    // the head of this file: what this returns is mounted at `#app` root, above
    // chrome, OUTSIDE `.route-workbench__content`'s stacking context.
    overlays: typeof def.overlays === 'function' ? def.overlays : undefined,
    load: typeof def.load === 'function' ? def.load : undefined,
    renderSection: typeof def.renderSection === 'function' ? def.renderSection : undefined,
    // Overnight-shell unit 2 (TASK 2B) — optional topbar subbar selector.
    // (ctx) => { segments:[{id,label,active}], meta:'' } | null. Called once
    // per render at the renderShell({...}) call site with the SAME shared ctx
    // the screen's own render(state, ctx) just mutated, so a screen's
    // subbar() can read its own ctx.* mirrors (e.g. timelineView) exactly as
    // render() left them. A screen with no subbar leaves this undefined —
    // app.js's `?? null` falls back to the pre-unit-2 empty subbar for it.
    subbar: typeof def.subbar === 'function' ? def.subbar : undefined,
    // Rail Q (2026-09-24 optimize-16) — OWNER: "it's always one side tab, never
    // two." Optional (state, ctx) => a model the ONE app sidebar draws in place
    // of the app nav while this route is open (Settings' section list), or
    // null. Called at the renderShell({...}) call site after render(), like
    // subbar above.
    sidebar: typeof def.sidebar === 'function' ? def.sidebar : undefined,
    // Seam E3: declared ctx reads + lazily-created state keys (both optional;
    // default to empty so every pre-E3 registerScreen() call/test still works).
    ctxKeys: Array.isArray(def.ctxKeys) ? def.ctxKeys.slice() : [],
    stateInit: (def.stateInit && typeof def.stateInit === 'object') ? { ...def.stateInit } : {},
    // w1d (2026-09-25 optimize-16, 1.1a spine): the state keys this screen
    // holds FOR ONE ARTIST. On an artist switch the spine resets every
    // declared key to its `stateInit` value (or null) — state/index.js
    // resetPerArtistState — so no screen can show the previous artist's data
    // or keep its half-finished form. Optional; defaults to none.
    perArtist: Array.isArray(def.perArtist) ? def.perArtist.filter((k) => typeof k === 'string' && k) : [],
  };
  _screens.set(route, entry);
  return entry;
}

// Look up the screen registered for a route, or undefined if none.
export function getScreen(route) {
  if (!route) return undefined;
  return _screens.get(route);
}

// Test/diagnostic helper: whether a screen is registered for a route.
export function hasScreen(route) {
  return _screens.has(route);
}

// Seam E3 — read a screen's declared metadata (ctxKeys/stateInit) without
// pulling the full render/load functions. Returns { ctxKeys, stateInit } with
// safe empty defaults when the route isn't registered.
export function getScreenMeta(route) {
  const entry = getScreen(route);
  if (!entry) return { ctxKeys: [], stateInit: {} };
  return { ctxKeys: entry.ctxKeys.slice(), stateInit: { ...entry.stateInit } };
}

// Seam E3 — every registered route, for boot-time seeding + the contract test
// to iterate over without reaching into the Map directly.
/** Every registered screen's per-artist keys, with the value each resets to. */
export function getPerArtistDeclarations() {
  const out = [];
  for (const [route, entry] of _screens) {
    for (const key of entry.perArtist || []) {
      const init = Object.prototype.hasOwnProperty.call(entry.stateInit, key) ? entry.stateInit[key] : null;
      out.push({ route, key, init });
    }
  }
  return out;
}

export function getAllScreenRoutes() {
  return Array.from(_screens.keys());
}

// Test helper: clear the registry. Not used in app code.
export function _clearScreens() {
  _screens.clear();
}
