'use strict';

// tests/render-regions.test.js — 154-4 / 154-6 B1, THE REGION-SPLIT RENDER
// ARCHITECTURE.
//
// THE DEFECT, measured on the packaged build against a real-shape DB:
//
//   · app.js had ONE commit point — `app.innerHTML = ${shellHtml}…` — and 83
//     render() call sites aimed at it, so every one of them destroyed and
//     rebuilt the ENTIRE document whatever had actually changed;
//   · one nav click produced 3–7 full-document rebuilds;
//   · the Content route wrote 10.5 MB of innerHTML;
//   · the 1 Hz elapsed clock full-rendered once a second, which annihilated
//     100% of clicks that straddled a tick (mousedown landed on a node the
//     swap deleted before mouseup) and cost 13.6 s of main-thread work per
//     30 s of IDLE time;
//   · six overlay entrance keyframes (modalin/ovfade) replayed on every
//     unrelated swap;
//   · a freshly-parsed sub-tab resolved its first computed style under the
//     opaque no-JS selected fill and then TRANSITIONED it away — three
//     "pressed" flashes per navigation.
//
// This file pins each of the five design elements that close it. The pins that
// belong to a pre-existing contract were EXTENDED in that contract's own test
// (compare-app-wiring, palette-app-wiring, s9-final-route-overlays, islands,
// motion-data-nav, covers-as-resources, u61/u66/u67, wave5-exit-gate,
// whats-new-modal); what is here is the new architecture's own floor.
//
// Mixed style, matching the suite: the region engine is pure and DOM-optional
// so it is exercised for real via dynamic import; app.js is DOM-dependent at
// module scope and is source-pinned, exactly as every other app.js contract in
// this suite is.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

const APP_JS = read('renderer', 'social', 'app.js');
const REGIONS_JS = read('renderer', 'social', 'core', 'render-regions.js');
const SHELL_CSS = read('renderer', 'social', 'styles', '02-shell-topbar.css');
const STYLES_CSS = read('renderer', 'social', 'styles.css');
const SUBS_JS = read('renderer', 'social', 'boot', 'subscriptions.js');
const COVER_SLOTS_JS = read('renderer', 'social', 'cover-slots.js');

const regionsUrl = new URL(
  '../renderer/social/core/render-regions.js',
  require('url').pathToFileURL(__filename),
).href;

async function freshRegions() {
  // Cache-busted so each test gets its own module state — the dirty set and the
  // armed frame are module-level by design (there is one renderer).
  return import(`${regionsUrl}?t=${Math.random()}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE HOST SPLIT
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/1: #app is a stable skeleton of three region hosts, written once per boot', () => {
  assert.match(
    APP_JS,
    /const REGION_HOSTS_HTML = `<div id="sa-chrome"><\/div><div id="sa-overlays">\$\{\s*OVERLAY_HOSTS\.map\(\(k\) => `<div data-overlay-host="\$\{k\}"><\/div>`\)\.join\(''\)\s*\}<\/div>`;/,
    'the skeleton is one chrome host plus the ordered overlay hosts',
  );
  assert.match(
    APP_JS,
    /function ensureRegionHosts\(app\) \{[\s\S]*?app\.innerHTML = REGION_HOSTS_HTML;[\s\S]*?_hostsMounted = true;[\s\S]*?resetCommitCache\(\);[\s\S]*?return true;/,
    'rebuilding the skeleton also forgets every recorded region string — nothing may be diffed against a DOM that is gone',
  );
  assert.match(
    APP_JS,
    /if \(ensureRegionHosts\(app\)\) markAllRegions\(\);/,
    'and a fresh skeleton dirties every region, because nothing on screen a moment ago still is',
  );
  // The ONLY two `app.innerHTML` writes left in the whole file.
  const writes = (APP_JS.match(/\bapp\.innerHTML = /g) || []).length;
  assert.equal(writes, 2, 'exactly two: the boot/loading card and the host skeleton');
});

test('B1/1: #sa-route IS the .view-wrap — the split introduces no new node in the body path', () => {
  assert.match(
    APP_JS,
    /<div id="sa-route" class="\$\{routeHostClass\}" data-nav="\$\{navFlag\}">\$\{routeInnerHtml\}<\/div>/,
    'the id is added to the element that was already the one stable body ancestor',
  );
  // The shell receives that host as its body slot, so a chrome commit carries
  // the route body with it and `#sa-route` is recreated by the same template.
  // perf U3: built around a slot so the chrome can be diffed without the
  // route body, then filled with that host for a full write.
  assert.match(APP_JS, /bodyHtml: CHROME_ROUTE_SLOT,/);
  assert.match(APP_JS, /const shellHtml = shellTpl == null \? null : fillChromeSlot\(shellTpl, routeHostHtml\);/);
  assert.match(
    APP_JS,
    /noteHost\(document\.getElementById\('sa-route'\), routeInnerHtml\);/,
    'after a chrome commit the (brand new) route host is recorded, not re-written',
  );
});

test('B1/1: the two genuinely new elements generate no boxes — display:contents, and nothing else', () => {
  assert.match(
    SHELL_CSS,
    /#sa-chrome,\s*#sa-overlays,\s*#sa-overlays > \[data-overlay-host\] \{\s*display: contents;\s*\}/,
    'the hosts are layout-invisible, so `.app.app--topbar`\'s height:100% still resolves against #app',
  );
  assert.match(STYLES_CSS, /#sa-overlays > \[data-overlay-host\] \{\s*display: contents;\s*\}/,
    'and the generated bundle carries it (npm run css:build was run, styles.css is never hand-edited)');
  // A background, transform, filter, opacity, contain, isolation or z-index on
  // a host would force a real box or a stacking context back into existence and
  // the route-overlay layer's z 230 would start resolving inside a host.
  const block = /#sa-chrome,[\s\S]*?\}/.exec(SHELL_CSS)[0];
  for (const banned of ['background', 'transform', 'filter', 'opacity', 'contain', 'isolation', 'z-index']) {
    assert.ok(!new RegExp(`\\b${banned}\\s*:`).test(block), `a host must never declare ${banned}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · OVERLAYS MOUNT ON OPEN — the entrance plays once per open
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/2: a host is written ONLY when its markup changed — the string diff IS the overlay lifecycle', async () => {
  const R = await freshRegions();
  const writes = [];
  const host = {
    set innerHTML(v) { writes.push(v); },
    get innerHTML() { return writes[writes.length - 1]; },
  };

  // Closed → open: one write, so `modalin` plays once.
  assert.equal(R.commitHost(host, ''), true);
  assert.equal(R.commitHost(host, '<div class="modal-overlay">A</div>'), true);
  // Four unrelated renders that leave the modal alone: NO write, so the
  // entrance keyframe cannot restart. This is the 6-restarts defect, closed.
  for (let i = 0; i < 4; i += 1) {
    assert.equal(R.commitHost(host, '<div class="modal-overlay">A</div>'), false);
  }
  assert.equal(writes.length, 2, 'open cost one write; four repaints cost none');
  // Close → reopen replays it once, which is correct.
  assert.equal(R.commitHost(host, ''), true);
  assert.equal(R.commitHost(host, '<div class="modal-overlay">A</div>'), true);
  assert.equal(writes.length, 4);
});

test('B1/2: wouldCommit answers the same question as commitHost, one step early', async () => {
  const R = await freshRegions();
  const host = { innerHTML: '' };
  assert.equal(R.wouldCommit(host, '<b>x</b>'), true);
  R.commitHost(host, '<b>x</b>');
  assert.equal(R.wouldCommit(host, '<b>x</b>'), false, 'a clean host would not be written');
  assert.equal(R.wouldCommit(null, 'anything'), false, 'and a missing host never would');
  // This is what lets the island harvest — which DETACHES nodes — run only for
  // DOM that is genuinely about to be replaced.
  assert.match(APP_JS, /const _chromeWrites = wantChrome && wouldCommit\(_chromeHostEl, shellHtml\);/);
  assert.match(APP_JS, /const _routeWrites = !_chromeWrites && wantRoute && wouldCommit\(_routeHostEl, routeInnerHtml\);/);
  // 154-7: one harvest per host actually being written, never a common
  // ancestor that also contains hosts this pass is leaving alone.
  assert.match(APP_JS, /const _islandTokens = _harvestRegions\.map\(\(regionEl\) => \[regionEl, harvestIslands\(regionEl\)\]\);/);
});

test('B1/2: an overlay string is never committed on a pass that did not ask for the overlays region', () => {
  // The strings default to '' when the region is clean, so the GATE has to be
  // on the commit, not on the value — an unrequested '' reaching commitHost
  // would close an open surface.
  assert.match(APP_JS, /const _overlayCommits = wantOverlays\s*\?\s*\[/);
  assert.match(APP_JS, /\s*: \[\];/);
  assert.match(APP_JS, /for \(const \[hostEl, html\] of _overlayCommits\) \{/);
  // The surfaces that mount OUTSIDE `#app` are members of the same region and
  // are gated the same way (the post drawer was the third; 1.9 removed it).
  assert.match(APP_JS, /if \(wantOverlays\) mountPaletteSurface\(commandPaletteHtmlStr\);/);
  assert.match(APP_JS, /if \(wantOverlays\) updateScrapeStatusRail\(/);
  // The what's-new focus entry survives the move (its own contract, re-asserted
  // here because this unit is what could have dropped it).
  assert.match(APP_JS, /focusFirstIn\('\.wn-modal', '\.wn-ok'\)/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · DIRTY FLAGS + rAF COALESCING
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/3: the dirty set is exactly three regions, and an unknown name is ignored rather than thrown', async () => {
  const R = await freshRegions();
  assert.deepEqual([...R.ALL_REGIONS], ['chrome', 'route', 'overlays']);
  assert.equal(R.hasDirtyRegions(), false);
  R.markRegions(['route', 'not-a-region']);
  assert.deepEqual([...R.dirtyRegions()], ['route'], 'a mis-typed region cannot take the renderer down');
  R.markRegions('overlays');
  assert.deepEqual([...R.dirtyRegions()].sort(), ['overlays', 'route']);
  R.markAllRegions();
  assert.equal(R.dirtyRegions().size, 3);
  R.clearRegions();
  assert.equal(R.hasDirtyRegions(), false);
});

test('B1/3: many requests inside one frame produce ONE commit', async () => {
  const R = await freshRegions();
  const frames = [];
  const realRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  try {
    let commits = 0;
    const commit = () => { commits += 1; };
    assert.equal(R.scheduleCommit(commit), true, 'the first request arms the frame');
    assert.equal(R.scheduleCommit(commit), false, 'the second joins it');
    assert.equal(R.scheduleCommit(commit), false, 'and so does the third');
    assert.equal(R.isCommitScheduled(), true);
    assert.equal(frames.length, 1, 'one rAF, not three');
    frames[0]();
    assert.equal(commits, 1, 'three requests, ONE commit');
    assert.equal(R.isCommitScheduled(), false);
  } finally {
    globalThis.requestAnimationFrame = realRaf;
  }
});

test('B1/3: a synchronous render absorbs a pending frame instead of committing twice', async () => {
  const R = await freshRegions();
  const frames = [];
  const realRaf = globalThis.requestAnimationFrame;
  const realCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = () => {};
  try {
    let commits = 0;
    R.scheduleCommit(() => { commits += 1; });
    R.cancelScheduledCommit();
    assert.equal(R.isCommitScheduled(), false);
    frames[0]();
    assert.equal(commits, 0, 'the cancelled frame is inert — the synchronous pass already did the work');
  } finally {
    globalThis.requestAnimationFrame = realRaf;
    globalThis.cancelAnimationFrame = realCancel;
  }
});

test('B1/3: without requestAnimationFrame the commit still runs — the renderer never silently stops painting', async () => {
  const R = await freshRegions();
  const realRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = undefined;
  try {
    let commits = 0;
    R.scheduleCommit(() => { commits += 1; });
    assert.equal(commits, 1);
  } finally {
    globalThis.requestAnimationFrame = realRaf;
  }
});

test('B1/3: app.js keeps render() synchronous-and-all-regions, and adds requestRender() beside it', () => {
  assert.match(
    APP_JS,
    /function render\(\) \{\s*markAllRegions\(\);\s*cancelScheduledCommit\(\);\s*_commitRender\(\);\s*\}/,
    'the 83 existing call sites keep their exact contract',
  );
  assert.match(
    APP_JS,
    /function requestRender\(regions = ALL_REGIONS\) \{\s*markRegions\(regions\);\s*scheduleCommit\(_commitRender\);\s*\}/,
  );
  // The navigation path: the activation paint joins the frame, so it and the
  // liquid-travel data commit settle into one commit whenever the load resolves
  // inside it. First paint stays synchronous — deferring the boot frame would
  // be a visible delay rather than a coalesced one.
  assert.match(APP_JS, /if \(!_booted\) render\(\);\s*else requestRender\(ALL_REGIONS\);/);
  // perf U3: renderAfterLiquidTravel commits the settle paint at once (a
  // navigation no longer rewrites the chrome, so the travelling marker is
  // never replaced) and still resolves on a real commit.
  assert.match(APP_JS, /function renderAfterLiquidTravel\(\) \{\s*render\(\);\s*return Promise\.resolve\(\);/);
  // Flags are taken AFTER every early return, so a pass that bailed out (the
  // typing guard, a transient surface travelling home) leaves them standing.
  const commitIdx = APP_JS.indexOf('function _commitRender()');
  const deferIdx = APP_JS.indexOf('_renderDeferredWhileTyping = true;', commitIdx);
  const transientIdx = APP_JS.indexOf('if (_transientBeforeRender()) return;', commitIdx);
  const takeIdx = APP_JS.indexOf('const _dirty = dirtyRegions();', commitIdx);
  assert.ok(deferIdx > -1 && transientIdx > -1 && takeIdx > -1);
  assert.ok(takeIdx > deferIdx && takeIdx > transientIdx,
    'the dirty snapshot is taken after every early return, never before one');
  assert.match(APP_JS, /if \(!wantChrome && !wantRoute && !wantOverlays\) return;/,
    'and a commit with nothing dirty does no work at all');
});

test('B1/3: chrome implies route, because the shell template carries the body inside it', () => {
  assert.match(
    APP_JS,
    /const wantChrome = _dirty\.has\(REGION_CHROME\) \|\| !document\.getElementById\('sa-route'\);/,
    'a missing route host forces chrome — only the shell can create it',
  );
  assert.match(APP_JS, /const wantRoute = wantChrome \|\| _dirty\.has\(REGION_ROUTE\);/);
  assert.match(APP_JS, /const wantOverlays = _dirty\.has\(REGION_OVERLAYS\);/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · TICKERS AND PUSHES REPAINT THEIR OWN REGION
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/4: the 1 Hz elapsed clock repaints its own regions, never the chrome', () => {
  // The GATE is byte-for-byte the one that was there — the tick fires on
  // exactly the same seconds it always did. Only its blast radius narrowed.
  assert.match(
    APP_JS,
    /const _onCollect = state\.route === 'data' && state\.dataSection === 'collect';\s*if \(_onCollect \|\| state\.activity\.open\) \{\s*requestRender\(_onCollect \? \[REGION_ROUTE, REGION_OVERLAYS\] : \[REGION_OVERLAYS\]\);\s*\}/,
    'the collect surface repaints the route (+ the status rail); a bare open Activity panel repaints overlays only',
  );
  // The one thing that must NOT be in either arm.
  const tick = /setInterval\(\(\) => \{[\s\S]*?\}, 1000\);/.exec(APP_JS)[0];
  assert.ok(!/REGION_CHROME/.test(tick), 'the topbar is never repainted by the clock');
  assert.ok(!/^\s*render\(\);\s*$/m.test(tick.split('_anyTimingPending()')[2] || ''),
    'the per-second arm no longer calls the full render');
});

test('B1/4: an IPC push marks only the regions it moves', () => {
  assert.match(
    SUBS_JS,
    /requestRender = render,/,
    'the region-scoped painter is injected the same way `render` already was, and falls back to it',
  );
  assert.match(
    SUBS_JS,
    /if \(state\.route === 'settings'\) requestRender\(\['route'\]\);/,
    'the creative-model push moves the Settings pane only — never the topbar',
  );
  assert.match(APP_JS, /await initSubscriptions\(\{\s*render,\s*requestRender,/);
});

test('B1/4: the post-commit repair passes run only when something was actually written', () => {
  // applyRestore / _transientAfterRender / glassScan / syncLiquidIndicator all
  // force style or layout and all exist to repair state an innerHTML write threw
  // away. With nothing written there is nothing to repair, and running them is
  // precisely the idle cost this unit removes.
  assert.match(APP_JS, /const _didCommit = _wroteAnything \|\| wantOverlays;/);
  assert.match(
    APP_JS,
    /if \(_didCommit\) \{[\s\S]*?applyRestore\(\);[\s\S]*?_transientAfterRender\(\);[\s\S]*?glassScan\(\);[\s\S]*?syncLiquidIndicator\(\);[\s\S]*?requestAnimationFrame\(\(\) => requestAnimationFrame\(applyRestore\)\)/,
    'the scroll-keeper double-pass keeps its exact order inside the guard',
  );
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE LIQUID PRE-STAMP
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/5: every registered tab/segment container is born in the handover state', () => {
  const IND = read('renderer', 'social', 'components', 'liquid-indicator.js');
  assert.match(IND, /export function liquidReadyAttr\(\) \{\s*return ' data-liquid="on"';\s*\}/,
    'the attribute comes from a FUNCTION on the engine module — a build that never loads the engine can never emit it, which is the same no-JS gate the stylesheet names');

  const SITES = [
    ['layout/shell.js', /<nav id="tabs" aria-label="Sections"\$\{liquidReadyAttr\(\)\}>/],
    ['screens/music/view.js', /id="\$\{SUBNAV_TABLIST_ID\}"[^>]*\$\{liquidReadyAttr\(\)\}>/],
    // 1.9 Plan D Content Task 1: Content's view switch is the kit K2 segmented
    // (view.js renderContentHead), which slides its own pill
    // (components/kit-seg-carry.js); Content registers no liquid tablist now.
    ['screens/explore/question-bar.js', /role="group"' \+ liquidReadyAttr\(\) \+ '>/],
    // 2026-09-24 optimize-16 Rail Q: Settings' list is the sidebar's #tabs while Settings is open.
    ['screens/settings/rail.js', /<nav id="tabs" aria-label="Settings sections"\$\{liquidReadyAttr\(\)\}>/],
  ];
  for (const [rel, re] of SITES) {
    const src = read('renderer', 'social', ...rel.split('/'));
    assert.match(src, re, `${rel} emits its container already carrying [data-liquid="on"]`);
    assert.match(src, /liquidReadyAttr/, `${rel} imports the pre-stamp from the engine`);
  }
  assert.doesNotMatch(read('renderer', 'social', 'screens', 'content', 'filters.js'), /liquidReadyAttr|registerTablist/);
});


/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE CARVE-OUTS THIS SPLIT HAD TO RE-HOME
   ═══════════════════════════════════════════════════════════════════════════ */

test('B1/6: cover slots are pruned exactly, not cleared wholesale', async () => {
  const url = new URL('../renderer/social/cover-slots.js', require('url').pathToFileURL(__filename)).href;
  const { coverSlot, coverSlotCount, resetCoverSlots, pruneDetachedCoverSlots } = await import(url);
  resetCoverSlots();
  const cache = {};
  const a = coverSlot('https://x/a.jpg', () => '<img class="a">', cache);
  const b = coverSlot('https://x/b.jpg', () => '<img class="b">', cache);
  assert.equal(coverSlotCount(), 2);
  const idA = /data-cover-slot="(cs\d+)"/.exec(a)[1];
  assert.ok(/data-cover-slot="cs\d+"/.test(b));

  // A route-only commit: `a` (the chrome's cover) is still mounted, `b` (the
  // route's) is gone. The blanket reset would have orphaned `a` — its node is
  // on screen waiting for a thumbnail that could then never arrive.
  const fakeDoc = { querySelector: (sel) => (sel.includes(idA) ? {} : null) };
  assert.equal(pruneDetachedCoverSlots(fakeDoc), 1, 'exactly the detached one is dropped');
  assert.equal(coverSlotCount(), 1, 'and the surviving slot is KEPT');
  resetCoverSlots();
  assert.equal(coverSlotCount(), 0, 'the blanket reset still exists for the boot/loading path');
});

test('B1/6: the prune runs after the commits, and the blanket reset is reserved for the boot card', () => {
  assert.match(COVER_SLOTS_JS, /export function pruneDetachedCoverSlots\(root\) \{/);
  const commitIdx = APP_JS.indexOf('let _wroteAnything = false;');
  const pruneIdx = APP_JS.indexOf('pruneDetachedCoverSlots();', commitIdx);
  assert.ok(pruneIdx > commitIdx, 'the prune asks the DOM the commits just left behind');
  assert.match(
    APP_JS,
    /_hostsMounted = false;\s*resetCommitCache\(\);\s*resetCoverSlots\(\);\s*clearRegions\(\);/,
    'the boot card owns #app wholesale, so it resets the skeleton, the diff record, the slots and the flags together',
  );
});

test('B1/6: the module never touches the DOM at import time', () => {
  assert.ok(!/\bdocument\s*\.\s*[A-Za-z_$]/.test(REGIONS_JS), 'render-regions.js touches no DOM API — it is pure/DOM-optional, so it is unit-testable');
  assert.ok(!/\bquerySelector|getElementById/.test(REGIONS_JS), 'it is handed hosts, it never goes looking for them');
  assert.match(REGIONS_JS, /let _committed = new WeakMap\(\);/,
    'the diff is keyed on the host ELEMENT, so a host that was itself replaced starts clean with no stale-key window');
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · 154-6 B2 — ONE NAVIGATION, ONE FULL COMMIT (the warm-route defect)

   B1's design point 3 promises that "a navigation's three renders settle to
   ONE commit per frame". An adversarial verification of B1 on the packaged
   build found that promise held on COLD routes and failed on WARM ones: one
   nav click to a route whose data was already resident produced TWO full-size
   `#sa-chrome` assignments (24.5 KB each in an empty profile, ~175 KB each
   against a real-shape DB) plus the trivial route-overlay commit.

   THE CAUSE, measured byte-exactly with a probe on the real `commitHost`: the
   two shell strings differed at ONE offset and by THIRTEEN bytes, all of them
   the freshness token —

     paint 1 (rAF activation)  <header class="tb" id="chrome" data-nav="fresh">
                               <div id="sa-route" class="view-wrap view-enter" data-nav="fresh">
     paint 2 (post-load render) <header class="tb" id="chrome" data-nav="same">
                               <div id="sa-route" class="view-wrap"            data-nav="same">

   — because `sameRoute` is answered against scroll-keeper's `_lastRoute`, and
   paint 1 ends with `commitRoute()`. The settle paint of a navigation always
   disagreed with the activation paint about whether that navigation happened.
   The per-host diff is not at fault and could not have caught it: the strings
   genuinely differed. The template was nondeterministic across one navigation.

   The fix is the NAVIGATION PAINT WINDOW in app.js (pinned there and in
   tests/motion-data-nav.test.js). What is pinned HERE is the consequence at
   the commit engine, exercised against the REAL module: identical settle paint
   → one write; a settle paint that actually changed the body (the cold route's
   skeleton→data two-step) → still two, exactly as the UX requires.
   ═══════════════════════════════════════════════════════════════════════════ */

// A host that counts real innerHTML assignments, which is the only thing this
// whole wave is measured in.
function makeCountingHost() {
  let value = '';
  const writes = [];
  return {
    get innerHTML() { return value; },
    set innerHTML(next) { value = next; writes.push(next.length); },
    writes,
  };
}

// The shell string, in the shape the defect lives in: a freshness token that
// appears three times, and a body that a route load may or may not change.
function shellString({ route, freshness, body }) {
  return [
    `<header class="tb" id="chrome" data-nav="${freshness}">`,
    `<nav id="tabs" aria-current="${route}"></nav></header>`,
    `<div id="sa-route" class="view-wrap${freshness === 'fresh' ? ' view-enter' : ''}" data-nav="${freshness}">`,
    body,
    '</div>',
  ].join('');
}

// One navigation, as app.js runs it: `requestRender(ALL_REGIONS)` at the click
// (coalesced into a frame) and a synchronous `render()` when loadRouteData
// resolves, which absorbs any frame still armed.
async function runNavigation(R, host, paints) {
  const frames = [];
  globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
  globalThis.cancelAnimationFrame = (id) => { frames[id - 1] = null; };
  try {
    const [activation, settle] = paints;
    // The click: mark every region and join the frame.
    R.markRegions(R.ALL_REGIONS);
    R.scheduleCommit(() => { R.clearRegions(); R.commitHost(host, activation); });
    // The frame lands before the browser paints.
    for (const fn of frames.splice(0)) if (fn) fn();
    // loadRouteData resolved: the synchronous, all-regions entry point.
    R.markAllRegions();
    R.cancelScheduledCommit();
    R.clearRegions();
    R.commitHost(host, settle);
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
  return host.writes;
}

test('B2/7: THE DEFECT — a warm nav whose two paints disagree about freshness commits the whole shell TWICE', async () => {
  const R = await freshRegions();
  R._resetRenderRegionsForTest();
  const host = makeCountingHost();
  const body = '<main>' + 'x'.repeat(20000) + '</main>';
  // The pre-B2 derivation: paint 1 sees sameRoute=false, paint 2 (after
  // commitRoute) sees sameRoute=true.
  const writes = await runNavigation(R, host, [
    shellString({ route: 'content', freshness: 'fresh', body }),
    shellString({ route: 'content', freshness: 'same', body }),
  ]);
  assert.equal(writes.length, 2, 'this is the measured defect, reproduced against the real commit engine');
  assert.equal(writes[0] - writes[1], 13,
    'and the whole difference is thirteen bytes of freshness token — two `fresh`→`same` and one ` view-enter`',
  );
});

test('B2/7: THE FIX — one freshness per navigation makes the warm settle paint diff clean: ONE full commit', async () => {
  const R = await freshRegions();
  R._resetRenderRegionsForTest();
  const host = makeCountingHost();
  const body = '<main>' + 'x'.repeat(20000) + '</main>';
  // With the navigation paint window open, BOTH paints of this navigation
  // report 'fresh' — and a warm route's body is byte-identical between them.
  const paint = shellString({ route: 'content', freshness: 'fresh', body });
  const writes = await runNavigation(R, host, [paint, paint]);
  assert.equal(writes.length, 1, 'one nav click = exactly ONE full-size chrome assignment');
  assert.ok(writes[0] > 20000, 'and it is the real, full-size one — not a truncated stand-in');
});

test('B2/7: NO COLD REGRESSION — when the load actually changed the body, the settle paint still commits', async () => {
  const R = await freshRegions();
  R._resetRenderRegionsForTest();
  const host = makeCountingHost();
  // The cold route's two-step, which is the UX this unit must NOT flatten: the
  // activation paint is the screen's own routeLoading skeleton, the settle
  // paint is the data. Same freshness on both (the window), different body.
  const writes = await runNavigation(R, host, [
    shellString({ route: 'music', freshness: 'fresh', body: '<main class="skeleton"></main>' }),
    shellString({ route: 'music', freshness: 'fresh', body: '<main>' + 'd'.repeat(20000) + '</main>' }),
  ]);
  assert.equal(writes.length, 2, 'skeleton first, data second — the two-step survives the fix');
  assert.ok(writes[1] > writes[0], 'and the second write is the data commit, not a repeat of the skeleton');
});

test('B2/7: a same-route data tick still commits when — and only when — the data moved', async () => {
  const R = await freshRegions();
  R._resetRenderRegionsForTest();
  const host = makeCountingHost();
  const settled = shellString({ route: 'content', freshness: 'same', body: '<main>42</main>' });
  R.commitHost(host, settled);
  assert.equal(host.writes.length, 1);
  R.commitHost(host, settled);
  assert.equal(host.writes.length, 1, 'a tick that changed nothing destroys no node — B1\'s floor, unchanged by B2');
  R.commitHost(host, shellString({ route: 'content', freshness: 'same', body: '<main>43</main>' }));
  assert.equal(host.writes.length, 2, 'and a tick that DID move a number still paints');
});

test('B2/7: the freshness token is the only thing B2 moved — the diff, the flags and the coalescer are untouched', () => {
  assert.match(
    REGIONS_JS,
    /export function commitHost\(el, html\) \{\s*if \(!el\) return false;\s*const next = _norm\(html\);\s*if \(_committed\.get\(el\) === next\) return false;\s*el\.innerHTML = next;\s*_committed\.set\(el, next\);\s*return true;\s*\}/,
    'commitHost is byte-for-byte what B1 shipped — B2 fixed the string it is handed, not the comparison',
  );
  assert.match(APP_JS, /function render\(\) \{\s*markAllRegions\(\);\s*cancelScheduledCommit\(\);\s*_commitRender\(\);\s*\}/,
    'the synchronous entry point still absorbs the armed frame rather than committing twice');
});
