// renderer/social/adapters/drill.js — W-INT-1 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 2, §7 W-INT-1). The ONE seed-then-navigate helper every "open X
// elsewhere, preconfigured" action routes through, consolidating the real
// copy-paste the spec names:
//   - today/handlers.js:94-125  ('today-open-mover' + 'today-open-pin' — both
//     seed ctx.exploreConfig/ctx.exploreMode then navigateTo(ctx,'explore',…))
//   - [DELETED at U1.1 / D15] explore/handlers.js's 'explore-view-in-data' —
//     it seeded the Data screen's section via an afterClear hook and navigated
//     there. The action was already orphaned (no view emitted its data-action)
//     and its destination is retired, so it is gone rather than retargeted.
//   - screens/music/release/handlers.js:128-139 (openRelease, the handler
//     behind catalog-cards.js:98's `data-action="open-release"` — sets
//     ctx.currentReleaseId/ctx.route/ctx.musicSection/ctx.notice directly and
//     calls the rerender pump WITHOUT going through navigateTo/
//     applyRouteAndClearState at all — a genuinely different shape from the
//     other two, since Release is a conditional Music PILL, not a real route)
//
// drillTo() unifies both shapes behind one call: it always (a) pushes a
// breadcrumb frame onto ctx.drillStack, (b) applies the caller's seed onto
// ctx, then (c) either delegates to router/index.js's navigateTo() (the
// normal case — REHOMED_ROUTES redirect + the shared clear block apply) or,
// when `opts.bypassNavigate` is true, mirrors openRelease's exact shape
// (direct ctx mutation + straight to the rerender pump, no redirect/clear) —
// so the THIRD copy-paste's distinct "this isn't a real route change, it's a
// conditional pill" behavior is preserved byte-for-byte rather than forced
// into the wrong shape.
//
// Pure orchestration: no DOM, no IPC. Every mutation is `ctx.key = value`
// (ctx === the one shared app state at dispatch time, same posture every
// other screen handler already uses) — never a second state copy.
import { navigateTo } from '../router/index.js';
import { pushFrame, truncateTo, serializeStack } from '../core/drill-stack.js';
// U1.1 (audit F-00, verifier send-back): the bypassNavigate branches below set
// ctx.route DIRECTLY — they are the ONLY two navigation paths in the app that
// never reach navigateTo()'s choke point, which is exactly why they need the
// facts here. Read from the pure core/ module rather than through
// router/index.js: this file already imports the router, so either would work,
// but naming the real source keeps the dependency honest.
// U2.3: the per-route sentence rather than the bare RETIRED_ROUTE_NOTICE —
// both guards below know exactly which id they refused, so both can name where
// that capability actually went. raiseRetiredNotice() carries that sentence
// onto the banner field; it is the ONE author of the refusal object, shared
// with router/index.js and app.js's two boot bypasses.
import { RETIRED_ROUTES, RETIRED_FALLBACK_ROUTE, raiseRetiredNotice } from '../core/retired-routes.js';

// Deep-link sync (INTERACTION-SPEC §2 VERB 2: "the drilled state serializes
// to the URL hash — paste a link, land on the exact per-DSP breakdown").
// Best-effort, never throws (no `window`/`history` in a Node test
// environment — mirrors every other DOM-optional helper in this codebase,
// e.g. core/scroll-keeper.js's try/catch-wrapped DOM reads). Uses
// `history.replaceState` (not a `location.hash =` assignment) so writing the
// deep link never pushes a browser-history entry or fires `hashchange` — the
// app has NO hashchange listener (grep-verified: only `_applyHashParams`
// reads the hash, once, at boot), so a live listener isn't a risk either way,
// but replaceState is the more honest choice since this is state SYNC, not a
// user-initiated back/forward-able navigation.
function _syncHash(ctx) {
  try {
    if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') return;
    const encoded = serializeStack(ctx.drillStack);
    const query = encoded ? `?drill=${encoded}` : '';
    const next = `#/${ctx.route}${query}`;
    if (window.location.hash === next) return;
    window.history.replaceState(null, '', next);
  } catch (_) { /* best-effort — never blocks navigation */ }
}

// Applies a non-bypass frame's `section` onto its REHOMED_SECTIONS-style
// companion ctx field (settingsSection/dataSection/exploreMode/timelineView/
// musicSection) — mirrors router/index.js's applyRouteAndClearState's own
// REHOMED_SECTIONS branch shape exactly (same five routes, same field names),
// since a non-bypass drill frame's `section` IS that same kind of companion
// value. Shared by drillTo()'s afterClear hook, jumpToFrame()'s afterClear
// hook, AND app.js's boot-time hash-restore (`_applyHashParams`) so all three
// can never drift on which field a given route's section writes to. Exported
// (not module-private) for that third, cross-module caller.
export function applySectionForRoute(ctx, route, section) {
  if (section == null) return;
  if (route === 'settings') ctx.settingsSection = section;
  // U1.1 (audit F-00): the `route === 'data'` branch is DELETED. 'data' is a
  // retired route — navigateTo's choke point rewrites it to the fallback
  // before this hook runs, so seeding ctx.dataSection here could only leave a
  // Data-shaped value behind on a screen that is not Data.
  // S9 · U1: Explore's sub-selection field is `exploreFamily` (which question
  // is open) — `exploreMode` was the canvas-mode field, deleted with the
  // series builder. Same one-field-per-target-kind contract, new field.
  else if (route === 'explore') ctx.exploreFamily = section;
  else if (route === 'timeline') ctx.timelineView = section;
  else if (route === 'music') ctx.musicSection = section;
  // S6-C5: Content's three pills (Library · Comments · conditional Post).
  else if (route === 'content') ctx.contentSection = section;
}

// Reused by every call site below (mirrors today/handlers.js's local
// `rerender` helper) — falls back from the full reload pump to the
// render-only pump so a test ctx missing one hook still works, same posture
// openRelease's own `if (typeof ctx._rerenderWithLoad === 'function') … else
// if (typeof ctx._render === 'function') …` fallback used pre-consolidation.
// Syncs the deep-link hash to the (already-updated) ctx.drillStack/ctx.route
// FIRST, so the URL is honest even if the render pump itself is a no-op in a
// bare test ctx.
function _rerender(ctx) {
  _syncHash(ctx);
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

/**
 * The ONE drill-to-X entry point.
 *
 * @param {object} ctx — the shared app state/ctx (dispatch's ctx === state).
 * @param {object} opts
 *   opts.level     — one of core/drill-stack.js's LEVELS ('total'|'platform'|
 *                     'entity'|'event'|'point'). Required to push a frame —
 *                     an invalid/missing level makes pushFrame() a no-op
 *                     (honest-omission: the navigation still happens, it just
 *                     doesn't grow a breadcrumb for a caller that didn't
 *                     classify itself, so the rail never shows a bogus chip).
 *   opts.label     — breadcrumb chip text (plain text; escaped at render time
 *                     by the breadcrumb rail, never here).
 *   opts.route     — destination route the caller has ALREADY resolved to its
 *                     literal, pre-redirect value (mirrors every existing
 *                     navigateTo call site — REHOMED_ROUTES redirection still
 *                     happens inside navigateTo itself when !bypassNavigate).
 *   opts.section   — optional companion sub-navigation id (settingsSection /
 *                     dataSection / musicSection / exploreMode / timelineView).
 *                     Applied as an afterClear seed (matches every existing
 *                     REHOMED_SECTIONS consumer's shape) when !bypassNavigate;
 *                     applied directly onto ctx when bypassNavigate.
 *   opts.seed      — optional plain object of EXTRA ctx keys to set (e.g.
 *                     { exploreConfig, exploreMode } for the mover/pin case,
 *                     or { currentReleaseId } for the release case). Applied
 *                     BEFORE navigation for !bypassNavigate (mirrors the two
 *                     Today handlers setting ctx.exploreConfig/ctx.exploreMode
 *                     before calling navigateTo) and applied directly for
 *                     bypassNavigate (mirrors openRelease setting
 *                     ctx.currentReleaseId before the direct rerender call).
 *   opts.anchorId  — optional stable id for the drilled-into datum (release
 *                     id, post id, platform key) — carried onto the
 *                     breadcrumb frame for deep-link fidelity; NOT applied
 *                     onto ctx itself (that's what opts.seed is for).
 *   opts.beforeClear / opts.afterClear — optional hooks forwarded verbatim to
 *                     navigateTo() (ignored when bypassNavigate is true, since
 *                     there is no clear block to hook around in that mode).
 *   opts.bypassNavigate — true for the "conditional pill, not a real route"
 *                     shape (the openRelease case): skips navigateTo/
 *                     applyRouteAndClearState entirely and instead sets
 *                     ctx.route/ctx.[section key] directly (opts.sectionKey
 *                     names WHICH ctx field opts.section writes to, e.g.
 *                     'musicSection') then calls the rerender pump straight
 *                     away — byte-identical to the pre-consolidation
 *                     openRelease() body.
 *   opts.sectionKey — required alongside bypassNavigate: the ctx property
 *                     name opts.section should be written to (e.g.
 *                     'musicSection'). Ignored when !bypassNavigate (section
 *                     routing in that mode is handled by navigateTo's own
 *                     REHOMED_SECTIONS-shaped afterClear convention instead).
 *   opts.clearNotice — when true (default true for both modes, matching every
 *                     existing call site), clears ctx.notice as part of the
 *                     drill — mirrors openRelease's explicit `ctx.notice =
 *                     null` and navigateTo's own clear-block behavior (which
 *                     already nulls notice for the !bypassNavigate path, so
 *                     this flag is a genuine no-op there — kept only so the
 *                     bypass path matches the non-bypass path's guarantee
 *                     without the caller needing to know which mode it's in).
 *
 * @returns {Promise<void>|void}
 */
export function drillTo(ctx, opts = {}) {
  if (!ctx || typeof ctx !== 'object') return undefined;
  const {
    level, label, route, section = null, seed = null, anchorId = null,
    beforeClear, afterClear, bypassNavigate = false, sectionKey = null,
    clearNotice = true,
  } = opts;

  // Applies the breadcrumb push + the caller's extra ctx seed
  // (exploreConfig, currentReleaseId, …) together. A frame that fails
  // validation (missing level/label/route) is silently dropped by
  // pushFrame() itself (honest-omission) — this never blocks the actual
  // navigation even when a caller forgets to classify the drill.
  //
  // `baseStack` is the stack to push ONTO — for the bypass path this is
  // simply the LIVE ctx.drillStack (no clear block runs, so it's still
  // whatever it was); for the non-bypass path this MUST be a snapshot taken
  // BEFORE applyRouteAndClearState's own drillStack=[] wipe (see the
  // beforeClear capture below), or a multi-hop drill chain (Total → a route
  // change → per-platform → ANOTHER route change → per-entity) would only
  // ever show the LAST hop's single frame instead of the full accumulated
  // path — the whole point of the breadcrumb rail.
  const _applySeedAndFrame = (baseStack) => {
    ctx.drillStack = pushFrame(Array.isArray(baseStack) ? baseStack : [], {
      level, label, route, section, sectionKey, bypassNavigate, seed, anchorId,
    });
    if (seed && typeof seed === 'object') {
      for (const [key, value] of Object.entries(seed)) {
        ctx[key] = value;
      }
    }
  };

  if (bypassNavigate) {
    // Mirrors screens/music/release/handlers.js's openRelease() body exactly:
    // direct ctx.route + a single conditional-pill section key, no redirect,
    // no applyRouteAndClearState — so (unlike the non-bypass path below)
    // there is no clear block to race the breadcrumb push against; applying
    // seed+frame immediately is safe and matches openRelease's original
    // ordering (seed ctx.currentReleaseId, THEN mutate route/section/notice,
    // THEN rerender). Section here is NOT a REHOMED_SECTIONS companion — it
    // is Music's own conditional Release pill, hence the caller-supplied
    // sectionKey rather than the fixed settingsSection/dataSection/
    // exploreMode/timelineView branches navigateTo's redirect path knows about.
    //
    // U1.1 (audit F-00, verifier send-back): THE HOLE THIS CLOSES. Because this
    // branch assigns ctx.route directly and never calls navigateTo(), it walked
    // straight past the router's retired-route choke point. A crafted deep link
    // — `#/music?drill=[{"route":"data","bypassNavigate":true,"sectionKey":
    // "dataSection","section":"health",…}]` — reached the retired chassis with
    // zero toasts, and the sectionKey write seeded dataSection at boot. The
    // sectionKey bypass is the sharper half: it writes an ARBITRARY caller-named
    // key, so it cannot be covered by applySectionForRoute's own route-keyed
    // guard.
    if (RETIRED_ROUTES.has(route)) {
      _applySeedAndFrame(ctx.drillStack);
      ctx.route = RETIRED_FALLBACK_ROUTE;
      // Deliberately NOT applying sectionKey/section — they describe a surface
      // that no longer exists, and writing them would leave retired-screen
      // state on the fallback screen.
      if (clearNotice) ctx.notice = null;
      // EXACTLY ONE NOTICE SURFACE (second live-QA send-back). This was the
      // fourth of five places that raised its own refusal notice, and — like
      // the router's and app.js's — it raised a TOAST: four seconds, no banner,
      // and doubled up with the router's whenever both fired. All five now
      // write the same banner object through the same author.
      raiseRetiredNotice(ctx, route);
      return _rerender(ctx);
    }
    _applySeedAndFrame(ctx.drillStack);
    ctx.route = route;
    if (sectionKey && section != null) ctx[sectionKey] = section;
    if (clearNotice) ctx.notice = null;
    return _rerender(ctx);
  }

  // Normal case: delegate to the shared redirect+clear+load+render flow,
  // exactly as the 'route'/'navigate' app.js branches and every other
  // navigateTo() call site already do.
  //
  // ORDERING BUG THIS AVOIDS: applyRouteAndClearState (router/index.js) nulls
  // ctx.drillStack as part of its transient-UI-state clear block (same
  // posture as currentReleaseId/etc) — so pushing the breadcrumb
  // frame BEFORE calling navigateTo would have the clear block wipe it out
  // immediately after, AND a naive push-in-afterClear (reading ctx.drillStack
  // AFTER the clear) would only ever see the empty array the clear just left
  // behind — losing every prior frame on a multi-hop drill chain (Total → a
  // route change → per-platform → ANOTHER route change → per-entity). The fix
  // is two-part: (1) snapshot the PRE-clear stack via `beforeClear` (which
  // runs BEFORE applyRouteAndClearState), (2) push the new frame onto THAT
  // snapshot inside `afterClear` (which runs AFTER the clear, so the result
  // survives it). This mirrors the EXACT mechanism the codebase already uses
  // for this class of ordering bug (currentReleaseId's afterClear seed,
  // exploreFocusPlatform's afterClear seed — see router/index.js's own
  // 'navigate' handler in app.js), extended with a beforeClear capture since
  // (unlike currentReleaseId, a single scalar) the drill stack is an array
  // that must be PRESERVED-AND-EXTENDED, not just re-seeded. The caller's own
  // beforeClear/afterClear (if any) run in the same relative order they
  // always did (before/after this module's own work respectively).
  let _preClearStack = [];
  return navigateTo(ctx, route, {
    beforeClear: () => {
      _preClearStack = Array.isArray(ctx.drillStack) ? ctx.drillStack : [];
      if (typeof beforeClear === 'function') beforeClear();
    },
    afterClear: () => {
      if (typeof afterClear === 'function') afterClear();
      _applySeedAndFrame(_preClearStack);
      applySectionForRoute(ctx, route, section);
    },
    rerenderWithLoad: () => _rerender(ctx),
  });
}

/**
 * The breadcrumb rail's click handler — jump back to (and truncate the stack
 * to) an earlier frame. `index` is the frame's position in `ctx.drillStack`
 * BEFORE truncation (layout/breadcrumb-rail.js's chips carry `data-index`
 * matching this same array position). Re-derives the exact navigation the
 * frame originally described (its own route/section/sectionKey/
 * bypassNavigate/seed) rather than re-running whatever action originally
 * built it — the frame is a complete, self-sufficient description of "where
 * this chip goes," by construction (core/drill-stack.js's pushFrame only
 * accepts a frame with all the fields drillTo needs to reconstruct it).
 *
 * Truncates the stack to (and including) the target frame BEFORE re-applying
 * it — clicking "Spotify" in "Total › Spotify › Glass" both drops "Glass" AND
 * lands you back on the Spotify frame. Uses the SAME afterClear-hook ordering
 * fix as drillTo() (truncate happens inside afterClear, after
 * applyRouteAndClearState's own drillStack wipe, for the non-bypass path) so
 * a jump-back is not itself wiped by the clear block it triggers.
 *
 * @param {object} ctx
 * @param {number} index — position in ctx.drillStack of the frame to jump to.
 * @returns {Promise<void>|void}
 */
export function jumpToFrame(ctx, index) {
  if (!ctx || typeof ctx !== 'object') return undefined;
  const stack = Array.isArray(ctx.drillStack) ? ctx.drillStack : [];
  if (!Number.isInteger(index) || index < 0 || index >= stack.length) return undefined;
  const frame = stack[index];
  if (!frame) return undefined;

  const _truncateAndSeed = () => {
    ctx.drillStack = truncateTo(stack, index);
    if (frame.seed && typeof frame.seed === 'object') {
      for (const [key, value] of Object.entries(frame.seed)) {
        ctx[key] = value;
      }
    }
  };

  if (frame.bypassNavigate) {
    // U1.1 (audit F-00, verifier send-back): the SECOND half of the same hole
    // drillTo's own bypass branch carries — see its comment for the reproducer.
    // This one is the reachable end of it: a retired frame planted in
    // state.drillStack by a boot deep-link is turned into a real navigation the
    // moment the user clicks its breadcrumb chip
    // (`data-action="drill-jump" data-index="0"`). pushFrame now refuses to
    // ADMIT such a frame and _applyHashParams filters it out of a deserialized
    // stack, so this guard is the third layer, not the only one.
    if (RETIRED_ROUTES.has(frame.route)) {
      _truncateAndSeed();
      ctx.route = RETIRED_FALLBACK_ROUTE;
      // Same reasoning as drillTo's bypass branch: the frame's sectionKey names
      // a retired surface's state field, so it is never written.
      ctx.notice = null;
      // The fifth. Same reasoning as drillTo's bypass branch just above.
      raiseRetiredNotice(ctx, frame.route);
      return _rerender(ctx);
    }
    _truncateAndSeed();
    ctx.route = frame.route;
    if (frame.sectionKey && frame.section != null) ctx[frame.sectionKey] = frame.section;
    ctx.notice = null;
    return _rerender(ctx);
  }

  return navigateTo(ctx, frame.route, {
    afterClear: () => {
      _truncateAndSeed();
      // Non-bypass frames carry `section` as a REHOMED_SECTIONS-style
      // companion (settingsSection/dataSection/exploreMode/timelineView/
      // musicSection) — apply it the same way drillTo()'s own afterClear
      // hook does (shared helper, so the two can never drift).
      applySectionForRoute(ctx, frame.route, frame.section);
    },
    rerenderWithLoad: () => _rerender(ctx),
  });
}
