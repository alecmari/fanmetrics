'use strict';

// tests/s9-final-route-overlays.test.js — S9 final QA, P1-1 and P1-2.
//
// ONE DEFECT, TWO SYMPTOMS, AND A PIN THAT PREVIOUSLY MISSED IT.
//
// `renderRouteWorkbench()` (app.js) wraps every routed body in
// `.route-workbench__content`, which 96-glass.css declares as
// `position: relative; z-index: 1`. That is a STACKING CONTEXT: every
// descendant resolves at rung 1 against the root, whatever z-index it writes
// for itself. Two route-owned overlays were emitted from inside it —
//
//   · the Report "Edit sections" catalog, which declared `z-index: 60` and
//     read as "tied with the topbar" but actually painted UNDER it. Its ✕ was
//     not hit-testable, and since the panel also had no scrim and no Escape,
//     opening it produced a surface with NO REACHABLE EXIT AT ALL.
//   · the Compare picker, which had already been raised to 230/240 chasing
//     exactly this symptom and STILL lost: `elementFromPoint` at its ✕
//     returned the account-menu button, so clicking ✕ opened the account menu.
//
// The milestone-2 pin that was supposed to catch the second one asserted Z
// NUMBERS (230 > 60, 240 > 230) and passed the whole time the live click was
// broken — because a z-index only ranks an element against siblings in its OWN
// context. Every stacking assertion in this file therefore RESOLVES THE RUNG
// THE WAY A BROWSER DOES: walk the ancestor chain, stop at the first ancestor
// that establishes a stacking context, and compare THAT ancestor's rung.
//
// THE FIX IS A LAYER, NOT A NUMBER. `core/screens.js` gained an
// `overlays(state, ctx)` slot; app.js mounts what it returns at `#app` ROOT
// inside `.route-overlays` (00-base.css, z 230 — above `header.tb`'s 60), a
// sibling of the shell exactly like the artist drawer, the Activity panel and
// the compare tray. A surface mounted there declares no rung of its own, which
// is the point: the NEXT route overlay is correct by default.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
// This repo's recurring grep trap: these fixes carry long explanatory comments
// that QUOTE the very strings an assertion proves are gone. Any
// "must not appear" check reads the CODE, with prose stripped.
const stripJs = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^[ \t]*\/\/.*$/gm, ' ');

const BASE_CSS = stripCss(read('renderer/social/styles/00-base.css'));
const GLASS_CSS = stripCss(read('renderer/social/styles/96-glass.css'));
const TOPBAR_CSS = stripCss(read('renderer/social/styles/02-shell-topbar.css'));
const RPT_CSS = stripCss(read('renderer/social/styles/22-explore-rpt.css'));
const CMP_CSS = stripCss(read('renderer/social/styles/22-explore-cmp.css'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));

const APP_JS = read('renderer/social/app.js');
const SCREENS_JS = read('renderer/social/core/screens.js');
const EXPLORE_INDEX = read('renderer/social/screens/explore/index.js');
const EXPLORE_VIEW = read('renderer/social/screens/explore/view.js');
const RPT_VIEW = read('renderer/social/screens/explore/report/view.js');
const CMP_VIEW = read('renderer/social/screens/explore/compare/view.js');
const RPT_ACTIONS = read('renderer/social/screens/explore/report/actions.js');
const EXPLORE_HANDLERS = read('renderer/social/screens/explore/handlers.js');

function ruleBody(css, selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[},])\\s*${esc}\\s*\\{([^}]*)\\}`, 'm');
  const m = re.exec(css);
  assert.ok(m, `no \`${selector}\` rule found`);
  return m[2];
}

// ── Root-context resolution ────────────────────────────────────────────────
//
// The subset of the CSS stacking-context rule this app actually uses: a
// positioned box with a numeric z-index, an `isolation: isolate`, a
// transform/filter/backdrop-filter, or an opacity below 1.
function establishes(body) {
  const positioned = /position\s*:\s*(relative|absolute|fixed|sticky)/.test(body);
  const zm = /z-index\s*:\s*(-?\d+)/.exec(body);
  if (positioned && zm) return { yes: true, rung: Number(zm[1]) };
  if (/isolation\s*:\s*isolate/.test(body)) return { yes: true, rung: 0 };
  if (/(^|[;\s])(transform|filter|backdrop-filter)\s*:\s*(?!none)/.test(body)) return { yes: true, rung: 0 };
  const om = /(^|[;\s])opacity\s*:\s*(0(\.\d+)?)\s*(;|$)/.exec(body);
  if (om && Number(om[2]) < 1) return { yes: true, rung: 0 };
  return { yes: false, rung: null };
}

// `chain` runs OUTERMOST → innermost. The whole subtree resolves at the rung of
// the first ancestor that establishes a context — the leaf's own number is
// irrelevant once an ancestor has trapped it.
function resolvedRootRung(chain) {
  for (const link of chain) {
    const got = establishes(ruleBody(link.css, link.sel));
    if (got.yes) return { rung: got.rung, at: link.name };
  }
  return { rung: 0, at: '(root)' };
}

function chromeRung() {
  const m = /z-index\s*:\s*(-?\d+)/.exec(ruleBody(TOPBAR_CSS, '#chrome'));
  assert.ok(m, '#chrome must declare a z-index');
  return Number(m[1]);
}

function assertResolvesAboveChrome(what, chain) {
  const chrome = chromeRung();
  const resolved = resolvedRootRung(chain);
  // `chrome + 1` because the topbar's own account-menu trigger sits one rung
  // above `#chrome` — and that button is precisely what `elementFromPoint`
  // was returning at both ✕ positions.
  assert.ok(resolved.rung > chrome + 1,
    `${what} resolves at root rung ${resolved.rung} (trapped at ${resolved.at}); it must clear `
    + `#chrome (${chrome}) AND the topbar's own +1 account-menu rung`);
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 · THE COUNTER-PROOF — why no number could ever have worked
// ═══════════════════════════════════════════════════════════════════════════

test('P1: .route-workbench__content is a stacking context BELOW the chrome', () => {
  const trapped = establishes(ruleBody(GLASS_CSS, '.route-workbench__content'));
  assert.ok(trapped.yes,
    'this whole file is meaningless if the content plane stops establishing a '
    + 'stacking context — that fact is what capped both overlays');
  assert.ok(trapped.rung < chromeRung(),
    `it resolves at ${trapped.rung}, below #chrome (${chromeRung()}): ANYTHING a screen's `
    + 'render() emits is capped there, so raising a descendant z-index cannot help');
});

// 2026-09-25 optimize-16 w1d (DESIGN-1.6 §1.2 Q3 / §2.1, unit 1.1a): the
// route WORKBENCH wrapper is removed from app.js — content sits opaque on the
// window and glass is chrome only. The routed body is committed into #sa-route
// as-is, so there is no wrapper left to trap an overlay string; the overlay
// layer below stays the one right home for a viewport-docked surface.
test('P1: no route workbench wraps the body any more, and the overlay string is committed outside #sa-route', () => {
  assert.doesNotMatch(APP_JS, /function renderRouteWorkbench\(/, 'the wrapper function is gone');
  assert.doesNotMatch(APP_JS, /class="route-workbench lg lg--workbench"/, 'no workbench plate is emitted');
  assert.match(APP_JS, /const routeInnerHtml = wantRoute \? bodyHtml : null;/, 'the body goes into #sa-route as-is');
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 · THE LAYER
// ═══════════════════════════════════════════════════════════════════════════

test('P1: .route-overlays is one fixed layer, above chrome, inert when empty', () => {
  const body = ruleBody(BASE_CSS, '.route-overlays');
  assert.match(body, /position\s*:\s*fixed/, 'the layer owns the viewport');
  assert.match(body, /inset\s*:\s*0/);
  assert.match(body, /pointer-events\s*:\s*none/,
    'an empty layer (the common case — most routes own no overlay) must not '
    + 'swallow clicks across the whole viewport');
  const got = establishes(body);
  assert.ok(got.yes && got.rung > chromeRung() + 1,
    `the layer must resolve above #chrome and its +1 rung; got ${got.rung}`);
  assert.match(ruleBody(BASE_CSS, '.route-overlays > *'), /pointer-events\s*:\s*auto/,
    'real children take the pointer back');
});

test('P1: the layer sits BELOW the app-wide surfaces that must never be covered by a route', () => {
  const layer = establishes(ruleBody(BASE_CSS, '.route-overlays')).rung;
  // 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode (z 800) is retired; Present is itself
  // a route overlay, so the rung that must stay above the layer is the palette.
  const meeting = Infinity;
  const palette = Number(/z-index\s*:\s*(\d+)/.exec(
    stripCss(read('renderer/social/styles/10-command-palette.css')),
  )[1]);
  assert.ok(layer < meeting, `route overlays (${layer}) must not cover Meeting Mode (${meeting})`);
  assert.ok(layer < palette, `route overlays (${layer}) must not cover the command palette (${palette})`);
});

test('P1: app.js mounts the layer at #app ROOT, as a sibling of the shell', () => {
  // 154-4/154-6 B1: still its own string, now gated on the ROUTE region (the
  // layer is the screen's own `overlays(state, ctx)` output, so it can only be
  // rebuilt on a pass that ran that screen's render).
  assert.match(APP_JS, /const routeOverlayLayer = wantRoute\n\s*\? `<div class="route-overlays"/,
    'the layer is composed as its own string');
  // 154-4/154-6 B1: the layer keeps its identity and its DOM position — a
  // `.route-overlays` div at `#app` root, after the shell, in the SAME slot
  // `${routeOverlayLayer}` occupied in the old concatenation (host #5, between
  // whatsnew and compare-expanded). What changed is that it has its own host
  // and its own commit, and that it belongs to the ROUTE region rather than the
  // overlays one — `screens.overlays(state, ctx)` is documented to read the
  // mirrors its own render left in place, so it can only be rebuilt on a pass
  // that also ran that screen's render.
  assert.match(
    APP_JS,
    /const OVERLAY_HOSTS = Object\.freeze\(\[\s*'artist',\s*'activity',\s*'import',\s*'whatsnew',\s*'route',\s*'compare-expanded',\s*'compare-tray',\s*'shortcut',\s*\]\);/,
    'the layer sits at `#app` root beside the other shell-level overlays, in the same order as before',
  );
  assert.match(
    APP_JS,
    /<div id="sa-overlays">\$\{\s*OVERLAY_HOSTS\.map\(\(k\) => `<div data-overlay-host="\$\{k\}"><\/div>`\)\.join\(''\)\s*\}<\/div>/,
    'and the hosts are children of `#app` (via the display:contents `#sa-overlays`), never of the shell',
  );
  assert.match(
    APP_JS,
    /if \(wantRoute && commitHost\(_routeOverlayHostEl, routeOverlayLayer\)\) _wroteAnything = true;/,
    'the layer is committed into its own host, gated on the ROUTE region',
  );
});

test('P1: the layer is always present, and stamps the route it belongs to (escaped)', () => {
  const line = /const routeOverlayLayer = wantRoute\n\s*\? `[^`]*`\n\s*: '';/.exec(APP_JS);
  assert.ok(line, 'the layer literal must exist');
  assert.match(line[0], /data-route-overlays="\$\{escapeHtml\(state\.route \|\| ''\)\}"/,
    'the route stamp goes through escapeHtml like every other interpolated value');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 · THE REGISTRY SLOT — what makes the NEXT overlay correct by default
// ═══════════════════════════════════════════════════════════════════════════

test('P1: core/screens.js stores an `overlays` renderer per screen', () => {
  assert.match(SCREENS_JS, /overlays:\s*typeof def\.overlays === 'function' \? def\.overlays : undefined,/,
    'the registry must carry the slot, guarded the same way render/load are');
});

test('P1: renderBody() returns the overlay string SEPARATELY from the body html', () => {
  assert.match(APP_JS, /overlaysScreen\.overlays\(state, ctx\)/,
    'the slot is called with the same state and the SAME ctx the render just used');
  assert.match(APP_JS, /return \{ html, overlaysHtml, ctx \};/,
    'and returned separately — concatenating it into `html` is the bug');
});

test('P1: the Today fallback owns the overlay slot exactly as it owns render', () => {
  // An unregistered route draws Today's BODY; it must draw Today's OVERLAYS too,
  // or a future overlay on the home screen is silently dropped on precisely the
  // routes that fell back to it.
  assert.match(APP_JS, /const overlaysScreen = \(screen && screen\.render\) \? screen : getScreen\('today'\);/);
  assert.match(APP_JS, /const overlaysHtml = overlaysScreen && overlaysScreen\.overlays/,
    'the no-overlay branch yields an empty string, never undefined');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 · EXPLORE — the two surfaces that were trapped
// ═══════════════════════════════════════════════════════════════════════════

test('P1: Explore registers the overlay slot and resolves the ACTIVE segment only', () => {
  assert.match(EXPLORE_INDEX, /overlays:\s*\(state, ctx\) => renderExploreOverlays\(state\.explore, ctx\),/);
  const fn = /export function renderExploreOverlays\(vm, ctx = \{\}\) \{[\s\S]*?\n\}/.exec(EXPLORE_VIEW);
  assert.ok(fn, 'renderExploreOverlays must exist');
  assert.match(fn[0], /isSegment\(ctx\.exploreSeg\)/);
  assert.match(fn[0], /isSegmentEnabled\(seg0\)/,
    'the SAME two checks the view runs, so an overlay can never outlive its segment');
  assert.match(fn[0], /return '';/,
    'an absent overlay is nothing on screen — never an absence panel filling a '
    + 'fixed full-viewport layer with an unclosable card');
});

test('P1-2: the Compare picker resolves ABOVE the chrome in the ROOT context', () => {
  assertResolvesAboveChrome('the compare picker ✕', [
    { name: '.route-overlays', css: BASE_CSS, sel: '.route-overlays' },
    { name: '.xc-scrim', css: CMP_CSS, sel: '.route-overlays .xc-scrim' },
    { name: '.xc-picker', css: CMP_CSS, sel: '.route-overlays .xc-picker' },
  ]);
});

test('P1-1: the Report Edit-sections catalog resolves ABOVE the chrome in the ROOT context', () => {
  assertResolvesAboveChrome('the Edit-sections ✕', [
    { name: '.route-overlays', css: BASE_CSS, sel: '.route-overlays' },
    { name: '.xrpt-cat-scrim', css: RPT_CSS, sel: '.route-overlays .xrpt-cat-scrim' },
    { name: '.xrpt-catalog.lg', css: RPT_CSS, sel: '.route-overlays .xrpt-catalog.lg' },
  ]);
});

test('P1: neither overlay is emitted by its segment BODY any more', () => {
  const rptSeg = /export function renderReportSegment\(vm, ctx\) \{[\s\S]*?\n\}/.exec(RPT_VIEW);
  assert.ok(rptSeg, 'renderReportSegment must exist');
  assert.ok(!rptSeg[0].includes('renderCatalogPanel('),
    'the Report body must not emit the catalog — that is what trapped it');

  const cmpSeg = /export function renderCompareSegment\(vm, ctx\) \{[\s\S]*?\n\}/.exec(CMP_VIEW);
  assert.ok(cmpSeg, 'renderCompareSegment must exist');
  assert.ok(!cmpSeg[0].includes('renderPicker('),
    'the Compare body must not emit the picker — that is what trapped it');

  assert.match(stripJs(RPT_VIEW), /registerSegmentOverlay\('report', renderReportOverlay\);/);
  assert.match(stripJs(CMP_VIEW), /registerSegmentOverlay\('compare', renderCompareOverlay\);/);
});

test('P1: no surface inside the layer re-declares a rung of its own', () => {
  // The layer owns the rung. A surface that re-declares one is the first step
  // back into per-surface whack-a-mole — and reads as if it worked.
  const cases = [
    ['.route-overlays .xc-scrim', CMP_CSS],
    ['.route-overlays .xc-picker', CMP_CSS],
    ['.route-overlays .xrpt-cat-scrim', RPT_CSS],
    ['.route-overlays .xrpt-catalog.lg', RPT_CSS],
  ];
  for (const [sel, css] of cases) {
    assert.doesNotMatch(ruleBody(css, sel), /z-index/,
      `${sel} must not declare a z-index — .route-overlays already owns the rung`);
  }
});

test('P1: the layer and both surfaces survive into the built bundle', () => {
  assert.match(BUNDLE, /\.route-overlays\s*\{[^}]*position:\s*fixed/);
  assert.match(BUNDLE, /\.route-overlays \.xc-picker\s*\{/);
  assert.match(BUNDLE, /\.route-overlays \.xrpt-catalog\.lg\s*\{[^}]*position:\s*fixed/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 · THE OVERLAY CONTRACT the catalog was missing entirely
// ═══════════════════════════════════════════════════════════════════════════

test('P1-1: the catalog has all three house exits — scrim, ✕, Escape', () => {
  const fn = /function renderCatalogPanel\(slice, payload\) \{[\s\S]*?\n\}/.exec(RPT_VIEW);
  assert.ok(fn, 'renderCatalogPanel must exist');
  const src = fn[0];

  // 1 · the scrim, and the panel guarded against its own backdrop verb.
  const iScrim = src.indexOf('class="xrpt-cat-scrim"');
  const iPanel = src.indexOf('class="xrpt-catalog');
  assert.ok(iScrim >= 0 && iPanel > iScrim, 'the panel is a child of a real scrim');
  assert.match(src, /class="xrpt-cat-scrim" data-action="x-rpt-edit-close"/,
    'clicking the backdrop closes it');
  assert.match(src, /class="xrpt-catalog[^"]*"[^>]*data-modal-stop/,
    'and a click INSIDE the panel must not bubble out to that verb');

  // 2 · the ✕ — a delegated close, inside the raised panel, never inline.
  const xBtn = /<button type="button" class="xrpt-cat-close"[\s\S]*?<\/button>/.exec(src);
  assert.ok(xBtn, 'the ✕ must exist');
  assert.ok(src.indexOf('class="xrpt-cat-close"') > iPanel,
    'the ✕ is a child of the raised panel, not of the scrim');
  assert.match(xBtn[0], /data-action="x-rpt-edit-close"/);
  assert.match(xBtn[0], /aria-label="Close section catalog"/);
  assert.doesNotMatch(xBtn[0], /\son[a-z]+=/, 'no inline on* handler');

  // 3 · role, so a covering surface announces itself as one.
  assert.match(src, /role="dialog"/);
});

test('P1-1: Escape closes the catalog — the exit that simply did not exist', () => {
  assert.match(RPT_ACTIONS, /export function closeReportCatalog\(state\) \{/,
    'the Escape verb must be exported the way closeComparePicker is');
  const fn = /export function closeReportCatalog\(state\) \{[\s\S]*?\n\}/.exec(RPT_ACTIONS)[0];
  assert.match(fn, /state\.exploreRpt\.catalogOpen !== true\) return false;/,
    'it returns false when nothing was open, so the caller does not eat the key');
  assert.match(fn, /state\.exploreRpt = \{ \.\.\.state\.exploreRpt, catalogOpen: false, addAfter: null \};/,
    'immutable-style write, and the "+ Add section" seam dies with the panel it '
    + 'belonged to — an addAfter that outlives its catalog inserts the reader\'s '
    + 'next pick at a slot they can no longer see');
  assert.match(fn, /return true;/);
});

test('P1-1: the Escape verb is wired into the Explore cascade, above the question bar', () => {
  assert.match(EXPLORE_HANDLERS, /import \{ reportActions, ensureReportPayload, closeReportCatalog \}/);
  const src = stripJs(EXPLORE_HANDLERS);
  const iCatalog = src.indexOf('closeReportCatalog(state)');
  const iPicker = src.indexOf('closeComparePicker(state)');
  const iBar = src.indexOf('if (!wasMenu && wasParam == null && wasPin == null) return;');
  assert.ok(iCatalog > -1 && iPicker > -1 && iBar > -1, 'all three anchors must exist');
  assert.ok(iCatalog < iBar && iPicker < iBar,
    'both route overlays consume Escape BEFORE the question bar cascade — '
    + 'whatever is on top consumes it first');
  // And it returns focus to the control that opened it, per the house law.
  const block = src.slice(iCatalog, iPicker);
  assert.match(block, /\[data-action="x-rpt-edit-open"\]/,
    'focus returns to "Edit sections", not to <body>');
  assert.match(block, /event\.preventDefault\(\)/);
  assert.match(block, /event\.stopPropagation\(\)/);
});
