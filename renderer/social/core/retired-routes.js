// core/retired-routes.js — U1.1 (audit F-00). THE retired-route facts, and
// nothing else.
//
// WHY ITS OWN MODULE, rather than living in router/index.js where the resolver
// does: three of the four layers that must consult these facts are modules
// with deliberately narrow dependencies, and router/index.js is not narrow —
// it pulls in the `state` singleton, core/screens.js, the personas adapter and
// two screens/data/** cleanup hooks.
//
//   - core/drill-stack.js documents itself as a PURE data transform a test can
//     exercise without booting anything, and has zero imports. It is also
//     imported by three Music VIEW modules for one tiny href helper
//     (releaseDeepLinkHref). Importing the router there would drag the whole
//     app state singleton into those views to answer a seven-string question.
//
// Splitting the FACTS (pure strings and a Set) from the RESOLVER (which reads
// the rehome maps and is inherently router-shaped) lets every layer share ONE
// source of truth — the single failure mode this unit exists to prevent is a
// second, drifting list — without any of them taking on a dependency it should
// not have.
//
// router/index.js RE-EXPORTS all three names, so every existing importer and
// test keeps working unchanged and `router/index.js` remains the address you
// reach for when you want the resolver.

// Every route id that names a surface the beta does not ship. 'data' and
// 'admin' are the retired SCREENS; the next five are the aliases that used to
// redirect onto them (see the deleted REHOMED_ROUTES entries in
// router/index.js).
//
// U2.3 (audit F-32/F-23, owner gate G3) adds 'audience'. It was not an alias
// and not a dead chassis — it was a SECOND, unlabeled audience authority: the
// 1.0.2 standalone screen re-glassed, reachable only by the ⌘K palette and by
// direct route state, duplicating the purpose Explore's own Audience segment
// already owns. Two surfaces answering "who is listening" with two different
// pooling rules is the exact failure F-23 rules out ("never keep both as
// unlabeled audience authorities"), so Explore's segment is now the one
// address and this id joins the fail-closed set.
//
// ── 'export' IS NOT IN THIS SET, AGAIN, FOR A DIFFERENT REASON (S9-EXPLORE-
// REDESIGN.md §2.5b, U10 — "RETIRE the doorway, REUSE the machinery") ────────
// Its history: 'export' joined the fail-closed set as one of the five aliases
// that used to redirect onto the Data chassis; a later live-QA send-back found
// that left the owner's ONLY way to produce a file unreachable, so 'export' was
// pulled back out and re-registered as its own route (screens/data/export/
// index.js), reachable by two doors — Settings › Data & storage's "Open
// Export" button and the ⌘K "Open export" command.
//
// §2.5b superseded that: the export WORKBENCH is a doorway, not the engine.
// screens/data/export/view.js (the ~811-line rail UI) and handlers.js (its
// route-scoped actions) are DELETED along with index.js's registration — the
// 'export' route itself no longer exists. But `adapter.js` (loadExportVM/
// buildSheets/buildExportPayload) and `report-template.js` (buildReportBody/
// buildReportDoc) SURVIVE on disk: they are the raw-data spreadsheet + PDF
// engine, now imported directly by Explore › Report (screens/explore/report/**)
// and still by Meeting Mode (screens/meeting/adapter.js). Both former doors now
// point at route:'explore', exploreSeg:'report' instead of route:'export'.
//
// So 'export' does NOT belong in RETIRED_ROUTES (that would dead-end an old
// deep link with a toast, when the capability it asked for demonstrably still
// exists — same "false redirect is worse than no redirect" reasoning the
// RETIRED_ROUTE_NOTICE history above already had to learn once). It belongs in
// router/index.js's REHOMED_ROUTES instead, exactly like 'compare' → explore's
// 'compare' segment: `export: 'explore'` + REHOMED_SECTIONS's `export: 'report'`
// lands an old link on the segment that inherited its capability.
export const RETIRED_ROUTES = new Set(['data', 'admin', 'health', 'scrapers', 'sync', 'team', 'audience']);

// Where a rejected navigation lands. Director ruling: 'today', not
// 'connections' — Connections is not workspace-safe for a no-artist boot, and
// this fallback fires at boot (a persisted `sa_route` of 'data' is the single
// most likely trigger). Today is the home route and renders honestly with zero
// artists.
export const RETIRED_FALLBACK_ROUTE = 'today';

// What the user is told. Names where the capability WENT, not merely that
// something failed — a rejection the user cannot act on is just a dead end
// with a toast on it.
//
// U1.1 copy fix (live-QA send-back 5): this promised that "capture and device
// settings now live in Connections". Live Connections is READ-ONLY STATUS —
// it carries no capture controls and no device settings, so the notice was
// sending the reader to look for controls that are not there. Redirecting
// someone to a screen under a false description is worse than the dead end it
// replaced. The notice now names what Connections actually shows.
//
// Pinned by tests/retired-route-rejection.test.js — by IMPORT, not by literal,
// so this edit flows through every row without weakening the exactly-one-toast
// assertions.
export const RETIRED_ROUTE_NOTICE = 'That area was retired — connection and capture status now live in Connections.';

// ── PER-ROUTE NOTICES (U2.3, director ruling) ───────────────────────────────
//
// The single notice above was written for ONE retirement family: the Data/Admin
// chassis and its five aliases, all of which really did rehome onto Connections.
// 'audience' did not. Telling someone who asked for Audience that "connection
// and capture status now live in Connections" sends them to a screen that
// carries no audience data at all — the same false-redirect defect the U1.1 copy
// fix already had to repair once (see the note above), reintroduced from a
// different direction. A notice that names the WRONG destination is worse than
// no notice: it costs the reader a navigation before they learn nothing is
// there.
//
// So the shape is a MAP with a DEFAULT, not a second constant. RETIRED_ROUTE_
// NOTICE stays exported and stays the text every existing member gets — nothing
// about the Data/Admin family's copy changes, and every test that pins it by
// import keeps passing. A route with its own destination adds one row here.
//
// noticeFor() is the ONLY accessor call sites use, so a future retirement gets
// its own honest sentence by editing this map alone, never by touching the five
// places that raise the toast.
export const RETIRED_ROUTE_NOTICES = Object.freeze({
  audience: 'Audience analysis now lives in Explore → Audience.',
});

/**
 * noticeFor(route) — the sentence to show when `route` was refused.
 *
 * PURE, like everything else in this module: no toast, no DOM. Returns the
 * route's own notice when it has one, and RETIRED_ROUTE_NOTICE otherwise —
 * including for a route that is not retired at all, since a caller only reaches
 * here after resolveRoute() already said `rejected:true`.
 *
 * @param {string} route
 * @returns {string}
 */
export function noticeFor(route) {
  return Object.prototype.hasOwnProperty.call(RETIRED_ROUTE_NOTICES, route)
    ? RETIRED_ROUTE_NOTICES[route]
    : RETIRED_ROUTE_NOTICE;
}

/**
 * raiseRetiredNotice(carrier, route) — write the refusal onto the ONE field the
 * shell's dismissible banner reads.
 *
 * THE ONE AUTHOR OF THE BANNER OBJECT. Five paths can refuse a route — live
 * navigation (router/index.js), the two boot bypasses (app.js), and the two
 * bypassNavigate guards (adapters/drill.js) — and every one of them reaches the
 * banner through here. That is the whole point: the second live-QA send-back
 * was three DIFFERENT surfaces firing for one refusal (two toasts, no banner),
 * which only happened because each path raised its own.
 *
 * `retiredNotice` and NOT `notice`: app.js's render() drains `state.notice`
 * into a four-second toast on every paint, so a banner written there is a
 * toast wearing a banner's name.
 *
 * Single-shot: the router's clear block nulls it on every navigation, so it
 * explains the screen you just landed on and stops the moment you go somewhere
 * on purpose.
 *
 * PURE apart from the one assignment — no toast, no DOM. Callers guard
 * rejection themselves (they all already have a `rejected` / RETIRED_ROUTES
 * check in hand at the call site).
 *
 * @param {object|null} carrier  `state`, or a screen ctx standing in for it
 * @param {string} route         the REQUESTED route id, never the fallback
 */
export function raiseRetiredNotice(carrier, route) {
  if (!carrier) return;
  carrier.retiredNotice = { kind: 'info', text: noticeFor(route) };
}
