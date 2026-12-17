'use strict';

// W-INT-4 (docs/v5-redesign/INTERACTION-SPEC.md §2 VERB 3 COMPARE, §7
// W-INT-4) — the Compare Tray's app.js/state/ctx/router wiring: source-
// inspection idiom (mirrors tests/lens-app-wiring.test.js — app.js is a
// large, DOM-dependent monolith with no exported render/ctx internals, so
// its keydown-listener wiring and renderShell composition are pinned via
// static source inspection rather than a simulated keydown event). The
// actual pin/unpin/toggle/clear MECHANICS are exercised live (no source-
// pinning needed) in tests/compare-set.test.js / tests/compare-tray.test.js
// — this file only pins that app.js wires them at the right guard
// conditions and that state.comparePins/compareOpen are threaded per the
// dead-control rule every other shell-level key follows.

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

test('state/index.js: state.comparePins is initialized to [] and state.compareOpen to false', () => {
  assert.match(STATE_JS, /comparePins:\s*\[\],/);
  assert.match(STATE_JS, /compareOpen:\s*false,/);
});

test('ctx/build-ctx.js: GLOBAL_CTX_KEYS includes both \'comparePins\' and \'compareOpen\' (shell-level, cross-screen keys)', () => {
  assert.match(BUILD_CTX_JS, /GLOBAL_CTX_KEYS\s*=\s*\[[\s\S]*?'comparePins'[\s\S]*?'compareOpen'[\s\S]*?\]/);
});

test('ctx/build-ctx.js: buildCtx() threads ctx.comparePins as an array default and ctx.compareOpen as a boolean', () => {
  assert.match(BUILD_CTX_JS, /comparePins:\s*Array\.isArray\(state\.comparePins\)\s*\?\s*state\.comparePins\s*:\s*\[\],/);
  assert.match(BUILD_CTX_JS, /compareOpen:\s*!!state\.compareOpen,/);
});

test('router/index.js: applyRouteAndClearState does NOT clear comparePins/compareOpen on route-leave (persistent-across-routes, same posture as globalScope — "a pin made on Music must still be there on Timeline")', () => {
  // Anchor to the SAME clear block drillStack/lens/palette/shortcutSheetOpen
  // null out in (W-INT-5 extended the block through state.shortcutSheetOpen —
  // see the companion test right below), and assert comparePins/compareOpen
  // are absent from that specific block (not just absent from the whole
  // file, which would also pass if the field were renamed elsewhere by
  // mistake).
  const clearBlockMatch = ROUTER_JS.match(/state\.drillStack = \[\];[\s\S]*?state\.shortcutSheetOpen = false;\n\}/);
  assert.ok(clearBlockMatch, 'the drillStack/lens/palette clear block must exist');
  assert.ok(!clearBlockMatch[0].includes('comparePins'), 'comparePins must NOT be cleared alongside the per-visit UI state');
  assert.ok(!clearBlockMatch[0].includes('compareOpen'), 'compareOpen must NOT be cleared alongside the per-visit UI state');
});

test('router/index.js: applyRouteAndClearState DOES clear state.palette/state.shortcutSheetOpen on route-leave (W-INT-5 — per-visit UI state, same posture as drillStack/lens, NOT comparePins/globalScope\'s persistent posture)', () => {
  const clearBlockMatch = ROUTER_JS.match(/state\.drillStack = \[\];[\s\S]*?state\.shortcutSheetOpen = false;\n\}/);
  assert.ok(clearBlockMatch, 'the drillStack/lens/palette clear block must exist');
  assert.match(clearBlockMatch[0], /state\.palette = null;/);
  assert.match(clearBlockMatch[0], /state\.shortcutSheetOpen = false;/);
});

// ── app.js imports + mount ───────────────────────────────────────────────────

test('app.js: imports compareTrayHtml/compareExpandedHtml from components/compare-tray.js', () => {
  assert.match(APP_JS, /import\s*\{\s*compareTrayHtml,\s*compareExpandedHtml\s*\}\s*from\s*'\.\/components\/compare-tray\.js';/);
});

test('app.js: composes both compareTrayHtml(sharedCtx) and compareExpandedHtml(sharedCtx) into the final innerHTML string', () => {
  // 154-4/154-6 B1 gated the BUILD on the overlays region being dirty. The
  // ctx argument is unchanged and is still the ONE shared ctx — the tray's data
  // is a GLOBAL_CTX_KEYS entry (build-ctx.js), so it is available on every
  // pass, including one that skipped the routed screen's own render.
  assert.match(APP_JS, /compareTrayHtmlStr = wantOverlays \? compareTrayHtml\(sharedCtx\) : '';/);
  assert.match(APP_JS, /compareExpandedHtmlStr = wantOverlays \? compareExpandedHtml\(sharedCtx\) : '';/);
  // W-INT-5 appended commandPaletteHtmlStr/shortcutSheetHtmlStr to the same
  // composed string (the palette/sheet mount at shell level, same posture as
  // the compare tray) — the literal is updated here, not weakened.
  // UNIT 9 (bucket M) inserted meetingHtmlStr between the tray and the
  // palette for the same reason and by the same rule: Meeting Mode is another
  // shell-level `position: fixed` sibling of `.app`, and its slot sits BELOW
  // the palette (z 800 vs 950, 30-meeting-mode.css) so ⌘K still reaches a
  // presenter. Full-order pin, still exact — not loosened to a substring.
  // 1.9 Plan A (R12, part 2): Meeting Mode was retired into Present, and its
  // empty 'meeting' host and meetingHtmlStr slot are gone; the pin names one
  // fewer surface.
  //
  // U-LC1 RESCUE (live-QA send-back 2026-08-24): `${commandPaletteHtmlStr}`
  // LEFT this literal. The palette now mounts outside `#app` and is patched in
  // place (components/palette-mount.js) — being inside the wholesale swap cost
  // two rebuilt dialogs and a fresh SVG glass filter on every keystroke. The
  // pin stays exact and full-order; it simply names one fewer surface. The
  // palette's own mount path is pinned in tests/palette-app-wiring.test.js.
  // 1.5.2 (Unit F) inserted `${whatsNewHtml}` after `${importModalHtml}`: the
  // "What's new" popup, another shell-level overlay rendered off state and null
  // on every launch but the first one after an update. Full-order pin, still
  // exact — one more surface named, nothing loosened.
  // ── 154-4/154-6 B1 · THE ORDER SURVIVED THE SPLIT ─────────────────────────
  // There is no `app.innerHTML = ...` line to pin any more: the single commit
  // point became three regions with per-host string diffing (see
  // renderer/social/core/render-regions.js for the measured defect — 3-7
  // full-document rebuilds per nav click, 10.5 MB of innerHTML on Content,
  // 100% click loss under a 1 Hz tick). What that line actually GUARANTEED was
  // an exact, full DOM ORDER for the shell-level surfaces, and that guarantee
  // is what this pin now reads, in two halves:
  //
  //   1. OVERLAY_HOSTS — the host elements, in DOM order, which is the SAME
  //      order the old concatenation used (routeOverlayLayer is host #5,
  //      exactly where `${routeOverlayLayer}` sat between whatsNewHtml and
  //      compareExpandedHtmlStr).
  //   2. _overlayCommits — the string each host is committed with, in that
  //      same order.
  //
  // Full-order, still exact, in both halves — not loosened to a substring, and
  // not reduced to a membership check.
  assert.match(
    APP_JS,
    /const OVERLAY_HOSTS = Object\.freeze\(\[\s*'artist',\s*'activity',\s*'import',\s*'whatsnew',\s*'route',\s*'compare-expanded',\s*'compare-tray',\s*'shortcut',\s*\]\);/,
    'the eight overlay hosts keep the exact DOM order the one innerHTML literal used',
  );
  assert.match(
    APP_JS,
    /const _overlayCommits = wantOverlays\s*\?\s*\[\s*\['artist', artistDrawerHtml\],\s*\['activity', activityHtml\],\s*\['import', importModalHtml\],\s*\['whatsnew', whatsNewHtml\],\s*\['compare-expanded', compareExpandedHtmlStr\],\s*\['compare-tray', compareTrayHtmlStr\],\s*\['shortcut', shortcutSheetHtmlStr\],\s*\]/,
    'and each host is committed with the same string, in the same order',
  );
  // The chrome and the route (body + its own overlays layer) are the other two
  // regions, committed before the overlays so DOM order is chrome -> route ->
  // overlays exactly as the concatenation read.
  assert.match(APP_JS, /if \(wantChrome && commitHost\(_chromeHostEl, shellHtml\)\) \{/);
  assert.match(APP_JS, /if \(wantRoute && commitHost\(_routeOverlayHostEl, routeOverlayLayer\)\) _wroteAnything = true;/);
  assert.match(APP_JS, /for \(const \[hostEl, html\] of _overlayCommits\) \{\s*if \(commitHost\(hostEl, html\)\) _wroteAnything = true;\s*\}/);
  // And no region may go back to rewriting `#app` wholesale after boot: the
  // ONLY `app.innerHTML` assignments left are the boot/loading card and the
  // one-time host skeleton.
  const appInnerWrites = (APP_JS.match(/\bapp\.innerHTML = /g) || []).length;
  assert.equal(appInnerWrites, 2,
    'exactly two `app.innerHTML =` sites remain: the boot card and the host skeleton');
});

// ── keydown floor: `c` pins the focused entity, `Shift+C` toggles the tray ──

test('app.js: a bare `c` keypress activates the focused [data-pin] element via a real .click() (never a fabricated pin)', () => {
  const cBlock = APP_JS.match(/if \(\(event\.key === 'c' \|\| event\.key === 'C'\) && !event\.metaKey && !event\.ctrlKey\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(cBlock, 'a `c`/`C` keydown branch must exist');
  assert.match(cBlock[1], /tag === 'INPUT' \|\| tag === 'TEXTAREA' \|\| tag === 'SELECT'/, 'must bail out while a text field is focused');
  assert.match(cBlock[1], /el\.closest\('\[data-pin\]'\)/, 'must resolve the pin target via the real [data-pin] contract attribute');
  assert.match(cBlock[1], /pinTarget\.click\(\)/, 'must fire a REAL click on the native button (reuses the existing dispatcher, no second dispatch path)');
});

test('app.js: Shift+C toggles state.compareOpen only when something is pinned, and re-renders', () => {
  const cBlock = APP_JS.match(/if \(\(event\.key === 'c' \|\| event\.key === 'C'\) && !event\.metaKey && !event\.ctrlKey\) \{([\s\S]*?)\n    \}\n/);
  assert.ok(cBlock);
  assert.match(cBlock[1], /if \(event\.shiftKey\) \{/);
  assert.match(cBlock[1], /if \(!state\.comparePins\.length\) return;/, 'never opens an empty tray — the toggle is a no-op with nothing pinned');
  assert.match(cBlock[1], /state\.compareOpen = !state\.compareOpen;/);
  assert.match(cBlock[1], /render\(\);/);
});

// ── no accidental second island-bracket edit (T-ISL scoping discipline) ─────

test('app.js: the Compare Tray does NOT add a third harvestIslands/adoptIslands bracket call (LAWS-AUDIT B22 scope stays exactly 2 call sites)', () => {
  const harvestCount = (APP_JS.match(/harvestIslands\(/g) || []).length;
  const adoptCount = (APP_JS.match(/adoptIslands\(/g) || []).length;
  assert.equal(harvestCount, 1, 'exactly one harvestIslands( call site (plus the import) — the tray must not add a second');
  assert.equal(adoptCount, 1, 'exactly one adoptIslands( call site (plus the import) — the tray must not add a second');
});

// ── W-INTERACT-FIX-2 (send-back Bug 3): the .cpt-scrim backdrop-dismiss guard ──
//
// The expanded panel's new `.cpt-scrim` backdrop dispatches 'compare-toggle'
// (the SAME verb the tray's own Hide button uses) so clicking OUTSIDE the
// panel collapses it. Without a guard, a click INSIDE the panel (which has
// no data-action of its own) would bubble up to event.target.closest(
// '[data-action]'), resolve to the scrim's compare-toggle, and incorrectly
// close the panel on every inner click. app.js's click dispatcher needs its
// own guard clause for this — mirrors the pre-existing import-close/
// team-pair-close backdrop-dismiss guard shape exactly, just for a
// non-*-close-suffixed action name.

// ── The backdrop-dismiss guard, executed rather than described ──────────────
//
// S9 final-QA P1-1 GREEN-ASSERTION EDIT. These two tests used to pin the SHAPE
// of the guard: that a clause matching the literal
// `target.dataset.action === 'compare-toggle'` existed, and that it sat AFTER
// a clause matching the literal `/-(close|done)$/.test(...)`. Both literals are
// gone, because the guard's three hand-written special cases — each keyed on a
// CLASS NAME and a VERB NAME, each blind to the next surface — are replaced by
// the general rule its own comment always stated: an event that ORIGINATED
// inside `[data-modal-stop]` is not a backdrop dismiss. (The clause list was
// about to grow a fourth entry for the Report's Edit-sections scrim, and had
// silently never covered the Compare picker's own `.xc-scrim` at all.)
//
// The CLAIMS are unchanged and are now asserted by RUNNING the real predicate
// against a DOM shaped like the real tray, which is strictly stronger than
// matching its source text: a clause can be present and wrong, but a predicate
// that returns the right answer for the tray's scrim, the tray's own Hide
// button and a bare backdrop click is correct however it is written.
function backdropGuard() {
  const m = /function isBackdropEcho\(target, event\) \{[\s\S]*?\n  \}/.exec(APP_JS);
  assert.ok(m, 'app.js no longer carries the backdrop-dismiss guard');
  // eslint-disable-next-line no-new-func
  return new Function('target', 'event', `${m[0]}\nreturn !!isBackdropEcho(target, event);`);
}

function node({ classes = [], action = null, modalStop = false, parent = null }) {
  const n = {
    dataset: action ? { action } : {},
    classList: { contains: (c) => classes.includes(c) },
    parentNode: parent,
    _classes: classes,
    _modalStop: modalStop,
  };
  n.closest = (sel) => {
    let cur = n;
    while (cur) {
      if (sel === '[data-modal-stop]' && cur._modalStop) return cur;
      if (sel === '[data-action]' && cur.dataset && cur.dataset.action) return cur;
      if (sel.startsWith('.') && cur._classes.includes(sel.slice(1))) return cur;
      cur = cur.parentNode;
    }
    return null;
  };
  n.contains = (other) => {
    let cur = other;
    while (cur) {
      if (cur === n) return true;
      cur = cur.parentNode;
    }
    return false;
  };
  return n;
}

// The real shape: scrim(.cpt-scrim, data-action=compare-toggle) →
// panel(.cpt-expanded[data-modal-stop]) → a control inside it.
function trayDom() {
  const scrim = node({ classes: ['cpt-scrim'], action: 'compare-toggle' });
  const panel = node({ classes: ['cpt-expanded'], modalStop: true, parent: scrim });
  return { scrim, panel, inner: node({ classes: ['cpt-row'], parent: panel }) };
}

test('app.js: a click INSIDE the compare panel never bubbles out to the scrim and collapses it', () => {
  const guard = backdropGuard();
  const dom = trayDom();
  assert.equal(guard(dom.scrim, { target: dom.inner }), true,
    'a click on inert content inside [data-modal-stop] is not a backdrop dismiss');
  assert.equal(guard(dom.scrim, { target: dom.panel }), true,
    'nor is a click on the panel itself');
  assert.equal(guard(dom.scrim, { target: dom.scrim }), false,
    'but a click on the BARE scrim must still collapse the panel — the guard '
    + 'must not swallow every click');

  const clickListener = APP_JS.slice(
    APP_JS.indexOf("document.addEventListener('click', (event) => {"),
    APP_JS.indexOf("dispatch(target, 'click', event);"),
  );
  assert.match(clickListener, /if \(isBackdropEcho\(target, event\)\) return;/,
    'and the dispatcher must actually act on it — never dispatch when it is true');
});

test("app.js: the tray's OWN Hide button still fires compare-toggle from inside the panel", () => {
  // This is the claim the old "separate clause, positioned after" pin was
  // really protecting: `compare-toggle` is a genuine toggle the tray's own
  // button also dispatches, so a guard keyed on the VERB would have killed it.
  // The general rule cannot: the button resolves to ITSELF, which is a
  // DESCENDANT of the modal-stop rather than an ancestor of it.
  const guard = backdropGuard();
  const scrim = node({ classes: ['cpt-scrim'], action: 'compare-toggle' });
  const panel = node({ classes: ['cpt-expanded'], modalStop: true, parent: scrim });
  const hide = node({ classes: ['cpt-hide'], action: 'compare-toggle', parent: panel });
  assert.equal(guard(hide, { target: hide }), false,
    "the panel's own Hide button must still work");
});

test('app.js: the guard covers EVERY backdrop, including ones added after it was written', () => {
  // The regression this replaces a clause list to prevent. Neither of these
  // scrims was ever in the allowlist; both would have dismissed their panel on
  // a click on inert padding.
  const guard = backdropGuard();
  for (const [scrimClass, verb, panelClass] of [
    ['xrpt-cat-scrim', 'x-rpt-edit-close', 'xrpt-catalog'],  // Report → Edit sections
    ['xc-scrim', 'x-cmp-picker-close', 'xc-picker'],         // Compare → picker
    ['pal-overlay', 'palette-close', 'pal-dialog'],          // the command palette
    ['modal-overlay', 'cloudteam-invite-done', 'modal'],     // a cloud dialog
  ]) {
    const scrim = node({ classes: [scrimClass], action: verb });
    const panel = node({ classes: [panelClass], modalStop: true, parent: scrim });
    const inner = node({ classes: ['inert'], parent: panel });
    assert.equal(guard(scrim, { target: inner }), true,
      `${scrimClass}: a click inside the panel must not dismiss it`);
    assert.equal(guard(scrim, { target: scrim }), false,
      `${scrimClass}: a click on the bare backdrop must still dismiss it`);
  }
});
