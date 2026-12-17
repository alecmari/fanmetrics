// screens/explore/view.js — Explore screen render (S2-X1, DESIGN-SPEC §4.3;
// TASK 6-MAIN, docs/v5-redesign/OVERNIGHT-SHELL-REDESIGN/KICKOFF.md unit 6).
//
// Pure HTML-string render. No DOM, no data fetching, no window.api — the
// adapter (adapters/explore-adapter.js) + handlers.js's load() already shaped
// everything. This file emits class names + escaped values only.
//
// V5 REDESIGN (this wave): dropped `pageHeader` — the topbar owns the route
// title now.
//
// FR-14 (a) / SD-U50-1 CLOSED, 2026-08-18: the retained series-builder body
// (metric/platform/period/normalization rail, overlay/multiples/ranked/
// compare canvas, correlation shelf — ~800 lines) is DELETED, not merely
// hidden. EXPLORE-REFINED.html draws exactly two segments (Investigations,
// Audience) and five investigation families; it has no series builder, so
// nothing below the chassis's last section is the approved contract. FR-13's
// CSS-lift lane had shipped a display:none holding pattern for that region
// instead, because the JS-level removal reds 4 frozen test files that pin
// the deleted surface's source text and exported behaviour
// (`tests/qa-followup-wave.test.js` EX-12, `tests/screen-ctx-contract.test.js`,
// `tests/trends-defect-fixes.test.js`, `tests/signal-layer.test.js`) —
// tests/ is frozen for every W1-W4 unit. FR-14-CODE is the authorized
// removal; FR-14-TESTS transcribes the 4 files at equal strength immediately
// after. The now-page-owning render is the ported chassis alone: the two
// segments + the question bar + the canvas/evidence-rail grid, at the foot
// of this file.
// L17 (SD-U50-1 cleanup, bounded): the CSS holding pattern and the deleted
// region's own former name are gone from every renderer/** source and
// stylesheet now too — this header describes history only, never a live
// selector or export.
//
// Namespace: every class is `expl-*` (mirrors the cmp-*/tcb-* per-screen
// namespacing convention — see compare-view.js's header comment).
import { escapeHtml } from '../../lib.js';
import { routeSkeleton } from '../../components/skeleton.js';
// U-50 — the ported chassis (see the block at the foot of this file).
// U17 — the Ask landing + answer frame (ask-view.js).
import { renderAskHome, renderAskAnswer, askSlice } from './ask-view.js';
import {
  DEFAULT_SEGMENT, DEFAULT_FAMILY, isSegment, isSegmentEnabled, isFamily, familyById, defaultParams,
} from './families.js';
// SD-U50-2 — `noData()`, NOT `renderTypedState()`, for the three panes below.
// The typed-state ENVELOPE always emits U-09's provenance footer, and with no
// source recorded that footer prints a `.prov-glyph unknown` mark. The
// standing interaction contract (`tests/interaction-contract.test.js` rule 3,
// "a provenance glyph present ⇒ INSPECTABLE") then requires every such glyph
// to sit inside an `.mc-prov-target` Lens door. An absence footer's
// "source not recorded" ring is NOT a datum's provenance badge and has
// nothing for a Lens to open, so wiring one would be a dead control. `noData`
// is the same U-09 module, the same W1e-verbatim block, and carries no
// footer — so this is the shared vocabulary, not a second dialect (A6 holds).
// THE REAL FIX IS A TEST EDIT (exempt `.absence-foot-prov`-wrapped glyphs
// exactly as `.pxt-src-note` is already exempted) AND IT IS OUT OF THIS
// UNIT'S LANE. Raised as a contract question — every W1 screen that renders a
// typed state hits this identically.
import { noData } from '../../components/absence.js';

// ═══════════════════════════════════════════════════════════════════════════
// U-50 · THE PORTED CHASSIS — the two segments, the question bar, the
// canvas + evidence-rail grid.
//
// Contract: EXPLORE-REFINED.html:402-421 (subnav + `#qbar`/`#qmenu`/`#chippop`
// + `#scopes`), `#page{grid-template-columns:minmax(0,1fr) 340px}` (:96) =
// canvas + evidence rail, `setSeg()` :1852.
// ═══════════════════════════════════════════════════════════════════════════

// ── The body registry ────────────────────────────────────────────────────────
//
// The chassis owns the frame; the five family ANALYSES (U-51 growth/outliers/
// crossplat, U-52 timing/geo), the evidence rail and the Audience segment
// (U-53) are separate files in separate lanes tonight. They attach through
// this registry — the same self-register-at-import pattern U-10's
// `registerPopKeys` uses — rather than through a static import here, because
// a static import of a file that has not landed yet takes the whole screen
// down at module load.
//
// A body that has NOT registered renders U-09's typed-absent state naming what
// is missing. It is never a blank pane and never a stand-in chart.
//
// HANDOFF (return this to the orchestrator, do not write it yourself):
// U-90 adds the import lines to screens/explore/index.js once the family
// modules land — `import './families/growth.js';` and siblings.
// W1c stack FIX — TDZ SAFETY, and why these are not three `const … = new Map()`.
//
// Wiring the bodies (index.js's side-effect imports + handlers.js's loader
// imports) closes a legal ES-module cycle:
//   view.js → handlers.js → families/growth.js → view.js
// and a second one from the other entry point:
//   index.js → handlers.js → families/growth.js → view.js → handlers.js.
// Whichever module the importer reaches FIRST wins, and when it is view.js
// (every test that imports the view directly, and `screens/explore/view.js` is
// imported by name in several), view.js's own body has not run yet at the
// moment `families/growth.js:521` calls registerFamilyBody() — a top-level
// `const` binding is still in its temporal dead zone and the call throws
// `Cannot access '_familyBodies' before initialization`, taking the whole
// module down.
//
// A hoisted `function` + a hoisted `var` is the ONE form that is safe from
// every entry point: both are initialized before any module body runs, and the
// maps are created on first write. Do not "tidy" these back into `const`.
var _bodies;  // eslint-disable-line no-var
function _bodyMap(kind) {
  if (!_bodies) {
    _bodies = {
      family: new Map(), evidence: new Map(), segment: new Map(),
      // S9 final-QA P1-1/P1-2 — the per-segment ROUTE-OVERLAY register.
      segmentOverlay: new Map(),
    };
  }
  return _bodies[kind];
}

/** U-51 / U-52: `registerFamilyBody('growth', (vm, ctx) => html)`. */
export function registerFamilyBody(id, render) {
  if (!id || typeof render !== 'function') return;
  _bodyMap('family').set(id, render);
}
/** U-53: the per-family evidence rail, `registerEvidenceBody(id, fn)`. */
export function registerEvidenceBody(id, render) {
  if (!id || typeof render !== 'function') return;
  _bodyMap('evidence').set(id, render);
}
/** U-53: `registerSegmentBody('audience', (vm, ctx) => html)`. */
export function registerSegmentBody(id, render) {
  if (!id || typeof render !== 'function') return;
  _bodyMap('segment').set(id, render);
}
/** S9 final-QA P1-1/P1-2: `registerSegmentOverlay('compare', (vm, ctx) => html)`.
 *
 * A segment's VIEWPORT-DOCKED surfaces — the Compare picker, the Report
 * Edit-sections catalog — register here INSTEAD of being concatenated into the
 * segment body. What a body returns lands inside `.route-workbench__content`
 * (`position:relative; z-index:1`), a stacking context that caps every
 * descendant below chrome; what an overlay returns is mounted by app.js at
 * `#app` root inside `.route-overlays`, which is above it. Same registry
 * shape, same `(vm, ctx)` call, same one-render pass — a different mount.
 *
 * Only the ACTIVE segment's overlay is called (see `renderExploreOverlays`
 * below): a picker belonging to a segment the reader is not looking at is not
 * a hidden surface, it is a surface that does not exist. */
export function registerSegmentOverlay(id, render) {
  if (!id || typeof render !== 'function') return;
  _bodyMap('segmentOverlay').set(id, render);
}
/** Test/diagnostic: which bodies are attached right now. */
export function registeredBodies() {
  return {
    families: Array.from(_bodyMap('family').keys()),
    evidence: Array.from(_bodyMap('evidence').keys()),
    segments: Array.from(_bodyMap('segment').keys()),
    segmentOverlays: Array.from(_bodyMap('segmentOverlay').keys()),
  };
}

function _call(map, id, vm, ctx) {
  const fn = map.get(id);
  if (!fn) return null;
  try {
    const out = fn(vm, ctx);
    return typeof out === 'string' ? out : null;
  } catch (_) {
    // A family body that throws is a RECOVERABLE section error: the chassis,
    // the question bar and every other pane are unaffected, and saying so is
    // more honest than a blank canvas that looks like "no results".
    return noData(
      'This analysis could not be rendered.',
      'The rest of the screen is unaffected. Nothing below is a reading.',
    );
  }
}

function _notLanded(what, who) {
  // H-12 / S-1 `unsupported`: a capability fact about this build, not a gap in
  // the record. The distinction matters — "we did not capture it" and "this
  // build cannot draw it" are different sentences and A5's rule against
  // merging typed reasons applies to them too.
  return noData(
    what + ' is not available in this build.',
    'The question above is live and its scope is real; the analysis that answers it '
      + 'ships with ' + who + '. Nothing is drawn in its place.',
  );
}

// ── The Investigations pane ──────────────────────────────────────────────────

function renderInvestigations(vm, ctx) {
  const cur = isFamily(ctx.exploreFamily) ? ctx.exploreFamily : DEFAULT_FAMILY;
  const params = ctx.exploreParams || defaultParams();
  const songs = Array.isArray(ctx.exploreSongs) ? ctx.exploreSongs : [];
  // S9 · U3 — the lift family's `release` chip option feed. Same shape and
  // same posture as `songs`: an empty list is an honest state (the catalog has
  // not been read, or holds nothing), never a reason to invent an option.
  const releases = Array.isArray(ctx.exploreReleases) ? ctx.exploreReleases : [];
  const fam = familyById(cur);
  const barOpts = {
    cur, params, songs, releases,
    menuOpen: ctx.exploreMenuOpen === true,
    openParam: ctx.exploreChipParam || null,
  };

  // 2026-09-24 optimize-16 (U17) — ASK. The seat opens on the question-first
  // landing (suggestions · free text · Browse · saved); a question the reader
  // picks, types, saves or deep-links to opens the ANSWER frame, which wraps
  // the same family body and evidence rail the seat always drew.
  const ask = askSlice(ctx.exploreAsk);
  if (ask.view !== 'answer') return renderAskHome(vm, ctx, barOpts);

  const canvas = _call(_bodyMap('family'), cur, vm, ctx)
    || _notLanded('The ' + (fam ? fam.k : cur) + ' analysis', 'its own family module');
  const rail = _call(_bodyMap('evidence'), cur, vm, ctx)
    || _notLanded('The evidence rail', 'the evidence unit');

  return renderAskAnswer(vm, ctx, {
    ...barOpts, scope: ctx.exploreScope || null, canvas, rail,
  });
}

// ── The Audience pane ────────────────────────────────────────────────────────

function renderAudienceSegment(vm, ctx) {
  const body = _call(_bodyMap('segment'), 'audience', vm, ctx)
    || _notLanded('The Audience segment', 'the Audience unit');
  return '<div class="xaud" data-scroll-preserve="explore-audience">' + body + '</div>';
}

// ── The Compare pane (S9 · U5) ───────────────────────────────────────────────
//
// Attaches through the SAME segment registry Audience uses (screens/explore/
// compare/view.js ends in `registerSegmentBody('compare', …)`), so this file
// still knows nothing about it beyond the id. It brings its own `.xpage` grid
// — canvas + evidence rail, the same two-column frame Investigations draws —
// because its rail is per-COMPARISON, not per-family, and the family rail
// registry has no entry that could serve it.

function renderCompareSegment(vm, ctx) {
  const body = _call(_bodyMap('segment'), 'compare', vm, ctx)
    || _notLanded('The Compare segment', 'the Compare unit');
  return '<div class="xcmp" data-scroll-preserve="explore-compare">' + body + '</div>';
}

// ── The Report pane (S9 · U10) ───────────────────────────────────────────────
//
// Attaches through the SAME segment registry Audience and Compare use
// (screens/explore/report/view.js ends in `registerSegmentBody('report', …)`).
// It brings its own `.xpage` grid — document pane + actions rail — for the same
// reason Compare does: its rail is per-DOCUMENT, and the family evidence
// registry has no entry that could serve it.
//
// NOTE the scroll-preserve id is on the wrapper only; the document canvas and
// the actions rail carry their own inside report/view.js, because a reader
// scrolled twelve pages into a preview must not be sent back to the cover by a
// repaint from an unrelated verb.

function renderReportSegment(vm, ctx) {
  const body = _call(_bodyMap('segment'), 'report', vm, ctx)
    || _notLanded('The Report segment', 'the Report unit');
  return '<div class="xrpt" data-scroll-preserve="explore-report">' + body + '</div>';
}

// ── Root ─────────────────────────────────────────────────────────────────────

export function renderExploreView(vm, ctx = {}) {
  if (ctx.routeLoading && !vm) {
    return routeSkeleton();
  }
  // S9 · U2 — a segment id can be VALID (isSegment) but not yet BUILT
  // (Compare/Report, families.js's `SEGMENTS`); only an enabled segment may
  // ever decide what renders beside the rail, so the two checks compose.
  const seg0 = isSegment(ctx.exploreSeg) ? ctx.exploreSeg : DEFAULT_SEGMENT;
  const seg = isSegmentEnabled(seg0) ? seg0 : DEFAULT_SEGMENT;
  // No eyebrow masthead here, deliberately: EXPLORE-REFINED.html gives the
  // route its title in the topbar and opens the page on the segment control.
  // The one "Analyst workspace" masthead in the tree is the retained builder's
  // own, so it retires in the same commit the builder does.
  const body = seg === 'investigations' ? renderInvestigations(vm, ctx)
    : seg === 'compare' ? renderCompareSegment(vm, ctx)
      : seg === 'report' ? renderReportSegment(vm, ctx)
        : renderAudienceSegment(vm, ctx);
  // 2026-09-27 optimize-16 nav — the seat row (`renderSegments()`,
  // question-bar.js) is RETIRED, not hidden: layout/shell.js's sidebar now
  // draws Audience and Reports as their own top-level doors, and Ask/Compare
  // stay reachable through ⌘K, so this in-page rail duplicated the sidebar's
  // own navigation. `renderSegments()` itself is untouched (a-seg is still a
  // real action — the sidebar's Audience/Reports rows dispatch it directly
  // when Explore is already open, via sidebarActionAttrs) — only this call
  // site stops drawing it.
  // U17 — which Ask view is on screen, for 20-explore.css's two-row frame.
  const askView = seg === 'investigations' ? askSlice(ctx.exploreAsk).view : '';
  return `<div class="page expl-screen expl-chassis" data-explore-seg="${escapeHtml(seg)}"${askView ? ` data-ask-view="${escapeHtml(askView)}"` : ''}>
    <div class="expl-main">${body}</div>
  </div>`;
}

// ── The route-overlay slot (S9 final-QA P1-1 / P1-2) ─────────────────────────
//
// `screens.overlays(state, ctx)` for this route. Called by app.js immediately
// after `renderExploreView` above, with the SAME ctx, and mounted at `#app`
// root inside `.route-overlays` — ABOVE chrome, outside
// `.route-workbench__content`'s stacking context.
//
// It resolves the ACTIVE segment exactly as the view above does (same two
// checks, same order) so an overlay can never outlive the segment that owns it:
// switching segments removes it from the DOM on the very next paint whether or
// not its own open-flag was cleared.
//
// A registered overlay that throws yields '' — NOT the `noData` envelope a
// segment body gets. An absent overlay is simply nothing on screen, and
// printing an absence panel into a fixed full-viewport layer would put an
// unclosable card over the whole app.

export function renderExploreOverlays(vm, ctx = {}) {
  if (ctx.routeLoading && !vm) return '';
  const seg0 = isSegment(ctx.exploreSeg) ? ctx.exploreSeg : DEFAULT_SEGMENT;
  const seg = isSegmentEnabled(seg0) ? seg0 : DEFAULT_SEGMENT;
  const fn = _bodyMap('segmentOverlay').get(seg);
  if (!fn) return '';
  try {
    const out = fn(vm, ctx);
    return typeof out === 'string' ? out : '';
  } catch (_) {
    return '';
  }
}
