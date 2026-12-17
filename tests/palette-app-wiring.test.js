'use strict';

// W-INT-5 (docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 5 NAVIGATE, §7
// W-INT-5) — the command palette's app.js/state/ctx/router wiring: source-
// inspection idiom (mirrors tests/lens-app-wiring.test.js / tests/compare-
// app-wiring.test.js — app.js is a large, DOM-dependent monolith with no
// exported render/ctx internals, so its keydown-listener wiring and
// renderShell/innerHTML composition are pinned via static source inspection
// rather than a simulated keydown event). The actual state mutation
// MECHANICS (openPalette/closePalette/paletteResults/toggleShortcutSheet,
// the registered actions) are exercised live (no source-pinning needed) in
// tests/command-palette.test.js and tests/nav-index.test.js — this file only
// pins that app.js wires the keyboard floor at the right guard conditions,
// in the right order relative to pre-existing branches, and that
// state.palette/state.shortcutSheetOpen/ctx.palette/ctx.shortcutSheetOpen/
// ctx.coachMarksSeen are threaded per the dead-control rule every other
// shell-level key follows.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'app.js'), 'utf8');
const STATE_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
const BUILD_CTX_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
const ROUTER_JS = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'router', 'index.js'), 'utf8');

// ── state init + ctx threading ───────────────────────────────────────────────

test('state/index.js: state.palette is initialized to null, state.shortcutSheetOpen to false, state.coachMarksSeen to null', () => {
  assert.match(STATE_JS, /palette:\s*null,/);
  assert.match(STATE_JS, /shortcutSheetOpen:\s*false,/);
  assert.match(STATE_JS, /coachMarksSeen:\s*null,/);
});

test('ctx/build-ctx.js: GLOBAL_CTX_KEYS includes \'palette\', \'shortcutSheetOpen\', and \'coachMarksSeen\' (shell-level, cross-screen keys)', () => {
  assert.match(BUILD_CTX_JS, /GLOBAL_CTX_KEYS\s*=\s*\[[\s\S]*?'palette'[\s\S]*?'shortcutSheetOpen'[\s\S]*?'coachMarksSeen'[\s\S]*?\]/);
});

test('ctx/build-ctx.js: buildCtx() threads ctx.palette/ctx.shortcutSheetOpen/ctx.coachMarksSeen with honest defaults', () => {
  assert.match(BUILD_CTX_JS, /palette:\s*state\.palette\s*\|\|\s*null,/);
  assert.match(BUILD_CTX_JS, /shortcutSheetOpen:\s*!!state\.shortcutSheetOpen,/);
  assert.match(BUILD_CTX_JS, /coachMarksSeen:\s*state\.coachMarksSeen\s*instanceof\s*Set\s*\?\s*state\.coachMarksSeen\s*:\s*new Set\(\),/);
});

test('router/index.js: applyRouteAndClearState nulls state.palette and state.shortcutSheetOpen on every route-leave (per-visit posture, same as drillStack/lens)', () => {
  const clearBlockMatch = ROUTER_JS.match(/state\.drillStack = \[\];[\s\S]*?state\.shortcutSheetOpen = false;\n\}/);
  assert.ok(clearBlockMatch, 'the drillStack/lens/palette clear block must exist');
  assert.match(clearBlockMatch[0], /state\.palette = null;/);
  assert.match(clearBlockMatch[0], /state\.shortcutSheetOpen = false;/);
});

// ── app.js imports ───────────────────────────────────────────────────────────

test('app.js: imports openPalette/closePalette/toggleShortcutSheet/paletteResults/paletteScopedResults/escapePalette/commandPaletteHtml/shortcutSheetHtml/loadSeenCoachMarks/PALETTE_INPUT_ID from components/command-palette.js', () => {
  // U-LC1 (Liquid Command): the keyboard floor now also drives
  // paletteScopedResults (arrow-nav/Enter, satellite-scope-aware) and
  // escapePalette (the two-phase Escape state machine) — both added
  // alongside the pre-existing imports, none removed.
  // U-LC1 RESCUE (live-QA send-back 3): `paletteScopeShortcut` joins the list
  // so ⌘1..⌘4 can be routed from the palette-open keydown gate without app.js
  // reaching for PALETTE_SCOPES itself — the digit→scope mapping keeps exactly
  // one owner. Additive; nothing was removed.
  assert.match(
    APP_JS,
    /import\s*\{\s*\n\s*openPalette,\s*closePalette,\s*toggleShortcutSheet,\s*paletteResults,\s*paletteScopedResults,\s*\n\s*escapePalette,\s*paletteScopeShortcut,\s*commandPaletteHtml,\s*shortcutSheetHtml,\s*loadSeenCoachMarks,\s*PALETTE_INPUT_ID,\s*\n\s*\}\s*from\s*'\.\/components\/command-palette\.js';/,
  );
  // …and the palette's stable-node mount, the surface's new lifetime owner.
  assert.match(APP_JS, /import \{ mountPaletteSurface \} from '\.\/components\/palette-mount\.js';/);
});

// ── boot: coachMarksSeen seeded from localStorage ───────────────────────────

test('app.js: initSocialApp() seeds state.coachMarksSeen = loadSeenCoachMarks() after _applyHashParams()', () => {
  const idx = APP_JS.indexOf('export async function initSocialApp');
  assert.ok(idx >= 0);
  const body = APP_JS.slice(idx, idx + 800);
  const hashIdx = body.indexOf('_applyHashParams();');
  const seedIdx = body.indexOf('state.coachMarksSeen = loadSeenCoachMarks();');
  assert.ok(hashIdx > -1 && seedIdx > -1, 'both anchors must exist in the boot function');
  assert.ok(hashIdx < seedIdx, 'coachMarksSeen must be seeded AFTER _applyHashParams (matches every other boot-seed ordering)');
});

// ── keydown floor: ⌘K/Ctrl+K opens the palette ──────────────────────────────

test('app.js: ⌘K/Ctrl+K opens the palette unconditionally (even while typing — the one exception to every other single-letter shortcut) and is checked FIRST in the keydown handler', () => {
  const kIdx = APP_JS.indexOf("if ((event.key === 'k' || event.key === 'K') && (event.metaKey || event.ctrlKey))");
  assert.ok(kIdx > -1, 'a ⌘K/Ctrl+K branch must exist');
  // W3 LIVE-QA send-back: the listener body was hoisted out of bindEvents()
  // into the named `_globalKeydown` (exported as `_globalKeydownForTest`) so a
  // suite can drive the REAL handler instead of re-implementing its branches.
  // The registration and the body are now two lines; this anchor follows the
  // body, which is what the ordering claim below is actually about.
  const keydownIdx = APP_JS.indexOf('function _globalKeydown(event) {');
  assert.ok(keydownIdx > -1, 'the global keyboard floor is a named, drivable function');
  assert.match(APP_JS, /document\.addEventListener\('keydown', _globalKeydown\);/, 'and it is still the registered document listener');
  const between = APP_JS.slice(keydownIdx, kIdx);
  // No OTHER conditional branch (an `if (` starting a real guard) appears
  // between the listener's opening brace and the ⌘K check — it really is
  // checked first, before every overlay-specific Escape branch.
  assert.ok(!/if \(event\.key === 'Escape'/.test(between), '⌘K must be checked before every Escape branch');
});

test('app.js: the ⌘K branch calls preventDefault, is a no-op when already open, else calls openPalette(state) + render()', () => {
  const kBlock = APP_JS.match(/if \(\(event\.key === 'k' \|\| event\.key === 'K'\) && \(event\.metaKey \|\| event\.ctrlKey\)\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(kBlock, 'a ⌘K/Ctrl+K branch body must exist');
  assert.match(kBlock[1], /event\.preventDefault\(\)/);
  assert.match(kBlock[1], /if \(state\.palette && state\.palette\.open\) return;/);
  assert.match(kBlock[1], /openPalette\(state\)/);
  assert.match(kBlock[1], /render\(\)/);
});

// W-INTERACT-FIX-1 (live-QA send-back): ⌘K opened the dialog but never
// focused #sa-palette-search, so a keyboard user's first keystrokes after
// opening landed nowhere.
//
// A292 (owner walkthrough, P0) — THAT FIX DID NOT HOLD, and this test is why
// it looked like it did. The single rAF scheduled by the ⌘K branch ran BEFORE
// render()'s own applyRestore double-rAF replay, which re-focuses the
// pre-render activeElement (`#main-content` at boot) — measured live:
// `document.activeElement` was still `#main-content` at t=200/800/2000ms after
// ⌘K, and every keystroke was dropped. Pinning the rAF pinned the losing half
// of a race. The guarantee is unchanged and is now asserted where it is
// actually kept: render() itself, so it survives the synchronous restore, both
// rAF replays, and every per-keystroke re-render.
test('app.js: the ⌘K branch opens the palette and repaints, and render() itself asserts focus into PALETTE_INPUT_ID', () => {
  const kBlock = APP_JS.match(/if \(\(event\.key === 'k' \|\| event\.key === 'K'\) && \(event\.metaKey \|\| event\.ctrlKey\)\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(kBlock, 'a ⌘K/Ctrl+K branch body must exist');
  assert.match(kBlock[1], /openPalette\(state\)/);
  assert.match(kBlock[1], /render\(\)/);
  // The hotkey branch must NOT re-introduce its own focus race.
  assert.ok(
    !/requestAnimationFrame/.test(kBlock[1]),
    'the ⌘K branch must not schedule its own focus frame — it loses to applyRestore\'s replay (A292)'
  );

  // render()'s restore pass owns it, unconditionally while the palette is open.
  const restore = APP_JS.match(/const applyRestore = \(\) => \{[\s\S]*?\n  \};/);
  assert.ok(restore, 'render()\'s applyRestore pass must exist');
  assert.match(restore[0], /if \(state\.palette && state\.palette\.open\)/, 'focus is asserted whenever the palette is open, not only on the hotkey path');
  assert.match(restore[0], /document\.getElementById\(PALETTE_INPUT_ID\)/, 'must look up the input by the shared PALETTE_INPUT_ID export, never a hardcoded id string');
  assert.match(restore[0], /input\.focus\(/);
  assert.match(restore[0], /closest\('\.pal-dialog'\)/, 'and must not steal focus back when it is already inside the dialog (a result row, the input itself)');
  // The assertion must run AFTER restoreFocus, which is the thing that was
  // undoing it — order is the whole fix.
  const rf = restore[0].indexOf('restoreFocus(focusSel)');
  const pal = restore[0].indexOf('state.palette.open');
  assert.ok(rf > -1 && pal > -1 && rf < pal, 'the palette focus assertion must run after restoreFocus, not before it');
});

// ── keydown floor: `?` opens the cheat-sheet ────────────────────────────────

test('app.js: `?` opens the cheat-sheet, never hijacking the key while a text field is focused', () => {
  const qBlock = APP_JS.match(/if \(event\.key === '\?' && !event\.metaKey && !event\.ctrlKey\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(qBlock, 'a bare `?` branch must exist');
  assert.match(qBlock[1], /tag === 'INPUT' \|\| tag === 'TEXTAREA' \|\| tag === 'SELECT'/, 'must bail out while a text field is focused');
  assert.match(qBlock[1], /toggleShortcutSheet\(state\)/);
  assert.match(qBlock[1], /render\(\)/);
});

// ── keydown floor: palette-open Esc/arrow/Enter ─────────────────────────────

test('app.js: while the palette is open, Esc closes it (checked before the D-38/E-10 branches, mirrors the Lens\'s own posture)', () => {
  const palGateIdx = APP_JS.indexOf('if (state.palette && state.palette.open) {');
  assert.ok(palGateIdx > -1, 'the palette-open keyboard-floor gate must exist');
  const d38Idx = APP_JS.indexOf("if (event.key === 'Enter' || event.key === ' ')");
  const e10Idx = APP_JS.indexOf('E-10: arrow-key navigation inside the calendar grid');
  assert.ok(d38Idx > -1 && e10Idx > -1);
  assert.ok(palGateIdx < d38Idx, 'the palette gate must be checked before D-38 Enter/Space activation');
  assert.ok(palGateIdx < e10Idx, 'the palette gate must be checked before the E-10 grid branch');

  const gateBody = APP_JS.slice(palGateIdx, APP_JS.indexOf('\n    }\n', APP_JS.indexOf('if (event.key === \'Enter\') {', palGateIdx)) + 8);
  assert.match(gateBody, /if \(event\.key === 'Escape'\) \{/);
  // U-LC1 (Liquid Command): Escape now hands off to escapePalette()'s
  // two-phase state machine (evaporate → retract → close) rather than
  // calling closePalette() directly from this branch — closePalette() is
  // still the eventual outcome (escapePalette calls it internally once the
  // query is already empty or a second Escape interrupts), but the literal
  // call site moved into command-palette.js.
  assert.match(gateBody, /escapePalette\(state\)/);
  assert.match(gateBody, /_keyboardRender\(\)/);
});

test('app.js: while the palette is open, ArrowUp/ArrowDown move activeIndex (clamped, never past either end) via an immutable state.palette reassignment', () => {
  const palGateIdx = APP_JS.indexOf('if (state.palette && state.palette.open) {');
  const gateEndIdx = APP_JS.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)", palGateIdx);
  const gateBody = APP_JS.slice(palGateIdx, gateEndIdx);
  assert.match(gateBody, /event\.key === 'ArrowDown' \|\| event\.key === 'ArrowUp'/);
  // U-LC1: arrow-nav now steps through the SCOPE-AWARE result list (matches
  // whatever the satellites currently narrow to), never the raw unscoped one.
  assert.match(gateBody, /paletteScopedResults\(state\)/);
  assert.match(gateBody, /Math\.max\(0, Math\.min\(cur \+ dir, Math\.max\(results\.length - 1, 0\)\)\)/, 'must clamp into [0, results.length-1], never go negative or past the end');
  assert.match(gateBody, /state\.palette = \{ \.\.\.state\.palette, activeIndex: next \};/, 'must reassign immutably (house rule 3), never state.palette.activeIndex = next directly');
});

test('app.js: while the palette is open, Enter executes the active row via a REAL .click() on its own button (reuses the existing dispatcher, no second dispatch path)', () => {
  const palGateIdx = APP_JS.indexOf('if (state.palette && state.palette.open) {');
  const gateEndIdx = APP_JS.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)", palGateIdx);
  const gateBody = APP_JS.slice(palGateIdx, gateEndIdx);
  assert.match(gateBody, /if \(event\.key === 'Enter'\) \{/);
  assert.match(gateBody, /document\.getElementById\(`pal-opt-\$\{state\.palette\.activeIndex \|\| 0\}`\)/);
  assert.match(gateBody, /row\.click\(\)/);
});

test('app.js: the shortcut-sheet\'s own Esc-close branch is guarded by state.shortcutSheetOpen and comes after the palette gate', () => {
  const sheetEscIdx = APP_JS.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)");
  const palGateIdx = APP_JS.indexOf('if (state.palette && state.palette.open) {');
  assert.ok(sheetEscIdx > -1 && palGateIdx > -1);
  assert.ok(palGateIdx < sheetEscIdx, 'the palette gate must be checked before the standalone sheet Esc branch');
});

// ── shell-level mount composition ───────────────────────────────────────────

test('app.js: the `?` sheet stays in the composed innerHTML literal (last, above Meeting Mode); the PALETTE is mounted outside #app instead', () => {
  // 154-4/154-6 B1: built only when the OVERLAYS region is in the commit, from
  // the same one shared ctx (the palette reads GLOBAL_CTX_KEYS only).
  assert.match(APP_JS, /commandPaletteHtmlStr = wantOverlays \? commandPaletteHtml\(sharedCtx\) : '';/);
  assert.match(APP_JS, /shortcutSheetHtmlStr = wantOverlays \? shortcutSheetHtml\(sharedCtx\) : '';/);
  // UNIT 9 (bucket M): meetingHtmlStr joined the same composed literal, and
  // the sheet stays LAST so it outranks the presentation layer in DOM order
  // exactly as it does in z-order.
  //
  // U-LC1 RESCUE (live-QA send-back, blocking 1/2/5) — `${commandPaletteHtmlStr}`
  // LEFT this literal, and that is the fix rather than a regression. The
  // palette is the one surface that repaints on every keystroke, and being
  // inside the wholesale `#app.innerHTML` swap meant two fresh `.pal-dialog`
  // nodes and a fresh SVG glass filter per letter (lgf-17→37→57→77 measured
  // live), an 85-120ms stall each time, and — because core/islands.js's
  // implicit focus island then re-adopted the LIVE input over the freshly
  // rendered one — a field that kept its old text after the state cleared it.
  // It now mounts into its own `#palette-root` on document.body and is patched
  // in place (components/palette-mount.js), the same bracket the post drawer
  // used before 1.9 removed it. Both halves
  // are pinned below so neither can be undone silently.
  assert.match(
    APP_JS,
  // S9 final-QA P1-1/P1-2 inserted `${routeOverlayLayer}` after
  // `${importModalHtml}`: 00-base.css's `.route-overlays`, the ONE fixed layer
  // (z 230) that owns the rung for a route's own viewport-docked surfaces. It
  // mounts here, a sibling of the shell, because anything a screen's render()
  // emits is sealed inside `.route-workbench__content` (`position:relative;
  // z-index:1`) and can never paint above chrome, whatever z it declares.
  // Full-order pin, still exact — one more surface named, nothing loosened.
  // 1.5.2 (Unit F) inserted `${whatsNewHtml}` after `${importModalHtml}`: the
  // "What's new" popup, another shell-level overlay rendered off state and null
  // on every launch but the first one after an update. Full-order pin, still
  // exact — one more surface named, nothing loosened.
  // 154-4/154-6 B1: the one innerHTML literal became nine per-overlay hosts,
  // committed in the SAME order (`OVERLAY_HOSTS`) with the SAME strings
  // (`_overlayCommits`). The sheet is still LAST, and the palette is still
  // absent from the list — full-order pin, still exact.
  // 1.9 Plan A (R12, part 2): Meeting Mode's empty 'meeting' host and its
  // meetingHtmlStr slot are gone (it was retired into Present); the sheet is
  // still last.
    /const _overlayCommits = wantOverlays\s*\?\s*\[\s*\['artist', artistDrawerHtml\],\s*\['activity', activityHtml\],\s*\['import', importModalHtml\],\s*\['whatsnew', whatsNewHtml\],\s*\['compare-expanded', compareExpandedHtmlStr\],\s*\['compare-tray', compareTrayHtmlStr\],\s*\['shortcut', shortcutSheetHtmlStr\],\s*\]/,
  );
  assert.ok(
    !/_overlayCommits[\s\S]{0,400}commandPaletteHtmlStr/.test(APP_JS),
    'the palette must not be composed back into any `#app` region host',
  );
  assert.ok(
    !/innerHTML = `[^`]*commandPaletteHtmlStr/.test(APP_JS),
    'the palette must not be composed back into the #app innerHTML swap',
  );
  assert.match(APP_JS, /if \(wantOverlays\) mountPaletteSurface\(commandPaletteHtmlStr\);/,
    'the palette is mounted through its own stable-node slot, as a member of the OVERLAYS region');
  // The mount has to happen on the SAME synchronous pass, before the modality
  // engine stamps the dialog — otherwise the first keyboard observation point
  // finds a dialog with no focus entry or trap.
  // Anchored INSIDE render()'s body: `__syncOverlayModality()` is also called
  // from `_paletteTeardown()` (the re-film's BLOCKING-3 fix), which sits
  // earlier in the file, so a bare indexOf would compare the wrong pair.
  const swapIdx = APP_JS.indexOf('if (wantChrome && commitHost(_chromeHostEl, shellHtml)) {');
  const mountIdx = APP_JS.indexOf('if (wantOverlays) mountPaletteSurface(commandPaletteHtmlStr);', swapIdx);
  const modalityIdx = APP_JS.indexOf('__syncOverlayModality();', swapIdx);
  assert.ok(swapIdx > -1 && mountIdx > -1 && modalityIdx > -1 && mountIdx < modalityIdx,
    'the palette mounts before __syncOverlayModality() on the same pass');

  // RE-FILM BLOCKING-3 · the close path must NOT re-enter the whole-app render
  // synchronously, and must still deliver the close edge to the modality
  // engine on the dismissal's own tick (the palette lives outside #app, so
  // that engine's MutationObserver never sees it — this call is the only
  // delivery, and the security audit named it load-bearing).
  assert.match(APP_JS, /function _paletteTeardown\(\) \{[\s\S]*?mountPaletteSurface\(''\)[\s\S]*?__syncOverlayModality\(\)[\s\S]*?_deferFullRender\(\)[\s\S]*?\}/,
    'the palette teardown unmounts, syncs modality, THEN defers the shell repaint');
  assert.match(APP_JS, /if \(s\.key === 'palette'\) \{ _paletteTeardown\(\); return; \}/,
    "and the exit travel's onDone routes the palette through it instead of render()");
  assert.match(APP_JS, /function _deferFullRender\(\) \{[\s\S]*?requestIdleCallback\(/,
    'the deferred repaint goes to idle, not to the dismissal frame');
});

// U-LC1 RESCUE · the palette-scoped repaint, and its ONE boundary.
test('app.js: a keystroke/arrow/scope/Escape-phase repaints the PALETTE only, but every close still takes the full render', () => {
  assert.match(APP_JS, /function _palettePaint\(\) \{[\s\S]*?_lastDispatchAt = Date\.now\(\);[\s\S]*?mountPaletteSurface\(commandPaletteHtml\(state\)\);[\s\S]*?syncLiquidIndicator\(\);[\s\S]*?\}/,
    '_palettePaint stamps the TYPE-01 clock, patches the palette in place, THEN re-syncs the liquid pill (154-5: the '
    + 'fast path used to leave `.pal-liquid` sized from the last full render)');
  assert.match(APP_JS, /state\._renderPalette = _palettePaint;/,
    'and _palettePaint itself (not a second mount-only arrow) is exposed on state for command-palette.js\'s '
    + 'registered actions + Escape phase timers, so both fast-path entry points share the one synced painter (154-5)');
  // The Escape branch: phase 1 keeps the palette open (palette-only paint);
  // the close outcome needs the transient family's exit travel + focus
  // restore + the shell underneath, so it keeps the full render.
  const palGateIdx = APP_JS.indexOf('if (state.palette && state.palette.open) {');
  const gateEndIdx = APP_JS.indexOf("if (event.key === 'Escape' && state.shortcutSheetOpen)", palGateIdx);
  const gateBody = APP_JS.slice(palGateIdx, gateEndIdx);
  assert.match(gateBody, /escapePalette\(state\);\n\s*if \(state\.palette && state\.palette\.open\) _palettePaint\(\);\n\s*else _keyboardRender\(\);/);
  assert.match(gateBody, /paletteScopeShortcut\(state, event\.key\)/, '⌘1..⌘4 route through the shared scope mapping');
});

// ── no accidental second island-bracket edit (T-ISL scoping discipline) ─────

test('app.js: the palette does NOT add a third harvestIslands/adoptIslands bracket call (matches every prior W-INT unit\'s own scoping guard)', () => {
  const harvestCount = (APP_JS.match(/harvestIslands\(/g) || []).length;
  const adoptCount = (APP_JS.match(/adoptIslands\(/g) || []).length;
  assert.equal(harvestCount, 1, 'exactly one harvestIslands( call site (plus the import) — the palette must not add a second');
  assert.equal(adoptCount, 1, 'exactly one adoptIslands( call site (plus the import) — the palette must not add a second');
});

// ── 154-5 · the fast-path repaint re-syncs the liquid pill ──────────────────
//
// PROVEN DEFECT: the selected row's highlight pill (`.pal-liquid`, engine-
// driven per components/liquid-indicator.js's registerTablist('palette-rows',
// axis: 'y')) is sized ONLY when syncLiquidIndicator() runs. The fast path
// (_palettePaint / state._renderPalette, pinned above) used to call
// mountPaletteSurface() and stop — every keystroke and arrow step left the
// pill however tall the LAST FULL RENDER left it, so selecting a two-line row
// (title + meta) after a one-line row kept a one-line-tall pill, and
// 10-command-palette.css:506-508 suppresses the row's own background, so the
// meta line rendered with no highlight under it at all.
//
// This exercises the real engine (renderer/social/components/liquid-
// indicator.js), not app.js — app.js is DOM-dependent and only source-pinned
// in this file. The harness below is a minimal DOM shim, same idiom as
// tests/u61-liquid-indicator.test.js's makeEl/installDom: it implements only
// the surface liquid-indicator.js touches, so a module reaching for anything
// else fails here instead of silently working under one environment.
test('154-5: syncLiquidIndicator() (the fast path\'s new tail call) re-sizes a STALE `.pal-liquid` pill to the newly-selected row\'s full height, meta line included', async () => {
  function makeEl(tag, opts) {
    const o = opts || {};
    const el = {
      tag,
      className: o.className || '',
      _attrs: { ...(o.attrs || {}) },
      dataset: {},
      children: [],
      parent: null,
      style: {},
      _box: o.box || { top: 0, left: 0, width: 0, height: 0 },
      get firstChild() { return this.children[0] || null; },
      getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null;
      },
      setAttribute(name, value) { this._attrs[name] = String(value); },
      getBoundingClientRect() {
        return { left: this._box.left, top: this._box.top, width: this._box.width, height: this._box.height };
      },
      matches(sel) {
        if (sel.startsWith('.')) return String(this.className).split(/\s+/).includes(sel.slice(1));
        return this.tag === sel;
      },
      _walk(out) {
        for (const c of this.children) { out.push(c); c._walk(out); }
        return out;
      },
      querySelectorAll(sel) { return this._walk([]).filter((n) => n.matches(sel)); },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      appendChild(child) { child.parent = this; this.children.push(child); return child; },
      insertBefore(child, ref) {
        child.parent = this;
        const i = this.children.indexOf(ref);
        this.children.splice(i < 0 ? this.children.length : i, 0, child);
        return child;
      },
    };
    return el;
  }

  const priorDocument = globalThis.document;
  const priorAddEventListener = globalThis.addEventListener;
  try {
    // The real markup (command-palette.js:879): the indicator span is the
    // listbox's first child, then one `.pal-item` per result row. A one-line
    // row (title only) is 44px tall; a two-line row (title + meta) is 64px.
    // The pill starts STALE at 44px — exactly what a prior full render would
    // have left it at for a one-line selection — to prove this call is the
    // thing that fixes it, not some incidental first-layout value.
    const pill = makeEl('span', { className: 'pal-liquid', box: { top: 0, left: 0, width: 300, height: 44 } });
    const row1 = makeEl('div', {
      className: 'pal-item',
      attrs: { 'data-pal-key': 'r1' },
      box: { top: 0, left: 0, width: 300, height: 44 },
    });
    const row2 = makeEl('div', {
      className: 'pal-item',
      attrs: { 'data-pal-key': 'r2', 'aria-selected': 'true' },
      box: { top: 44, left: 0, width: 300, height: 64 },
    });
    const listbox = makeEl('div', { className: 'pal-listbox', box: { top: 0, left: 0, width: 300, height: 108 } });
    listbox.appendChild(pill);
    listbox.appendChild(row1);
    listbox.appendChild(row2);

    const fakeDocument = {
      addEventListener() { /* liquid-indicator.js's install() is a no-op without real events firing */ },
      querySelector(sel) { return listbox.matches(sel) ? listbox : listbox.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) { return listbox.matches(sel) ? [listbox] : listbox.querySelectorAll(sel); },
    };
    globalThis.document = fakeDocument;
    globalThis.addEventListener = () => {};

    const mod = await import(
      `file://${path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'liquid-indicator.js')}`
    );
    // Registers 'palette-rows' (axis: 'y', selector '.pal-listbox', current
    // row via aria-selected) as a side effect — the real registration this
    // repo ships, not a test-only stand-in.
    await import(
      `file://${path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'command-palette.js')}`
    );

    assert.equal(pill.style.height, undefined, 'sanity: the pill starts with no height WRITTEN by the engine yet');
    mod.syncLiquidIndicator();
    assert.equal(pill.style.height, '64.00px',
      '154-5: a two-line row (title + meta, 64px tall) gets a full-height pill after the fast-path\'s '
      + 'syncLiquidIndicator() call — not the stale 44px a one-line selection would have left it at');
  } finally {
    if (priorDocument === undefined) delete globalThis.document; else globalThis.document = priorDocument;
    if (priorAddEventListener === undefined) delete globalThis.addEventListener; else globalThis.addEventListener = priorAddEventListener;
  }
});
