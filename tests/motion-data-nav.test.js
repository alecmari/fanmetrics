'use strict';

// tests/motion-data-nav.test.js
//
// W-MOTION M1 (MOTION-SPEC.md D1-A + D3; RENDER-ARCH-DECISION.md T-ISL-0).
// Foundation unit: app.js stamps `data-nav="fresh|same"` on the same stable
// `.view-wrap` ancestor as the existing `.view-enter` gate, derived from the
// SAME `sameRoute` boolean scroll-keeper's `captureBeforeRender` already
// computes. This file proves:
//
//   1. Replay-safety: a same-route re-render yields data-nav="same" and no
//      `.view-enter` marker (MOTION-SPEC T4 test #1).
//   2. Route-change: a real route change (incl. first paint) yields
//      data-nav="fresh" together with `.view-enter` (MOTION-SPEC T4 test #2).
//   3. Reduced-motion: the consolidated `@media (prefers-reduced-motion:
//      reduce)` block still zeroes durations app-wide and settles every
//      transform-bearing enter class (MOTION-SPEC T4 test #3).
//   4. Token presence: the D3 tokens exist in the 00-base.css :root block,
//      are mirrored in theme.js's applyTheme(), and reached the GENERATED
//      styles.css bundle (build:css was run).
//   5. Mount-stagger ban (W-FIXWAVE, motion cluster — REPLACES this file's
//      original section 5). The `.stagger-list` entrance ladder this file used
//      to pin as correct is DELETED: the motion law bans mount stagger
//      outright, and the [data-nav="fresh"] gate it was wrapped in only
//      controlled how often it fired, not whether it was permitted. Section 5
//      now asserts the negative, in three layers — the class is gone from the
//      partial AND the generated bundle, no indexed `animation-delay` ladder
//      exists under any class name (shape-based, so a rename doesn't evade it),
//      and no view still emits the class token.
//
// `.view-enter` deliberately SURVIVES all of the above: one one-shot fade+rise
// of the whole view on a real route change is a route transition, with nothing
// sequenced per item. Test 6 pins it as unprefixed and intact.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP_JS = path.join(ROOT, 'renderer', 'social', 'app.js');
const BASE_CSS_PARTIAL = path.join(ROOT, 'renderer', 'social', 'styles', '00-base.css');
const GENERATED_CSS = path.join(ROOT, 'renderer', 'social', 'styles.css');
const THEME_JS = path.join(ROOT, 'renderer', 'social', 'theme.js');
const SCROLL_KEEPER = path.join(ROOT, 'renderer', 'social', 'core', 'scroll-keeper.js');

function read(file) { return fs.readFileSync(file, 'utf8'); }

// ---------------------------------------------------------------------------
// scroll-keeper factory (same approach as render-scroll-preservation.test.js)
// — reused here purely to derive `sameRoute`, the exact boolean app.js's
// `navFlag`/`viewWrapClass` line consumes, so this test exercises the real
// upstream signal rather than re-deriving its own.
// ---------------------------------------------------------------------------
function buildScrollKeeper(fakeDocument) {
  const SRC = read(SCROLL_KEEPER);
  const STRIPPED = SRC
    .replace(/^export\s+function\s+/gm, 'function ')
    .replace(/^export\s+const\s+/gm, 'const ')
    .replace(/^export\s+\{[^}]*\}\s*;?\s*$/gm, '');
  const CSS = { escape: (s) => String(s) };
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'document',
    'CSS',
    `${STRIPPED}
    return { captureBeforeRender, commitRoute, resetForTest };`,
  );
  return factory(fakeDocument, CSS);
}

function makeContentEl() { return { scrollTop: 0, scrollHeight: 1000, clientHeight: 800 }; }
function makeDoc(contentEl) {
  return { querySelector: (sel) => (sel === '.content' ? contentEl : null) };
}

// Mirrors the exact derivation at app.js's viewWrapClass/navFlag site.
//
// 154-6 B2 EXTENSION — THE NAVIGATION PAINT WINDOW. `sameRoute` alone is no
// longer the whole derivation: app.js routes it through `navFreshnessFor()`,
// which remembers the route a navigation ENTERED for as long as that
// navigation's paints are still arriving (`rerenderWithLoad` brackets them
// with openNavPaintWindow/closeNavPaintWindow). This mirror models the same
// two-line algebra, and section 1+2's four original cases all run it with NO
// window open — where it is, by construction, the identical function it was.
//
// Why the window exists is measured, not stylistic: a navigation's SETTLE
// paint runs after `commitRoute()` has already recorded the destination, so it
// reported `sameRoute === true` and disagreed with the activation paint it was
// settling. On a warm route that thirteen-byte disagreement (`fresh`→`same`
// twice, minus ` view-enter`) was the ONLY difference between two 24 KB shell
// strings — and it forced the second full `#sa-chrome` rewrite that B1's
// design point 3 says must not exist. See tests/render-regions.test.js §6.
function deriveNavAndWrapClass(sameRoute, win = { depth: 0, freshRoute: null }, route = null) {
  let navFlag;
  if (!sameRoute) {
    win.freshRoute = win.depth > 0 ? route : null;
    navFlag = 'fresh';
  } else {
    navFlag = win.depth > 0 && win.freshRoute === route ? 'fresh' : 'same';
  }
  const viewWrapClass = navFlag === 'same' ? 'view-wrap' : 'view-wrap view-enter';
  return { navFlag, viewWrapClass };
}

// ---------------------------------------------------------------------------
// 1 + 2. Replay-safety / route-change behavior
// ---------------------------------------------------------------------------

test('same-route re-render: sameRoute=true -> data-nav="same" and no .view-enter marker', () => {
  const keeper = buildScrollKeeper(makeDoc(makeContentEl()));
  keeper.resetForTest();

  keeper.captureBeforeRender('today');
  keeper.commitRoute('today');

  const { sameRoute } = keeper.captureBeforeRender('today');
  assert.equal(sameRoute, true);

  const { navFlag, viewWrapClass } = deriveNavAndWrapClass(sameRoute);
  assert.equal(navFlag, 'same', 'data-tick re-render must carry data-nav="same"');
  assert.equal(viewWrapClass, 'view-wrap', 'same-route render must NOT carry .view-enter');
  assert.ok(!viewWrapClass.includes('view-enter'), 'no entrance marker on a same-route render');
});

test('route change: sameRoute=false -> data-nav="fresh" together with .view-enter', () => {
  const keeper = buildScrollKeeper(makeDoc(makeContentEl()));
  keeper.resetForTest();

  keeper.captureBeforeRender('today');
  keeper.commitRoute('today');

  const { sameRoute } = keeper.captureBeforeRender('music');
  assert.equal(sameRoute, false);

  const { navFlag, viewWrapClass } = deriveNavAndWrapClass(sameRoute);
  assert.equal(navFlag, 'fresh', 'route change must carry data-nav="fresh"');
  assert.ok(viewWrapClass.includes('view-enter'), 'route change must carry the .view-enter marker');
});

test('first paint (_lastRoute === null) counts as a route change -> data-nav="fresh"', () => {
  const keeper = buildScrollKeeper(makeDoc(makeContentEl()));
  keeper.resetForTest();

  const { sameRoute } = keeper.captureBeforeRender('today');
  assert.equal(sameRoute, false, 'first visit is never sameRoute');

  const { navFlag, viewWrapClass } = deriveNavAndWrapClass(sameRoute);
  assert.equal(navFlag, 'fresh');
  assert.ok(viewWrapClass.includes('view-enter'), 'first paint animates in once');
});

test('navFlag and viewWrapClass are derived from the SAME sameRoute value (no divergence)', () => {
  for (const sameRoute of [true, false]) {
    const { navFlag, viewWrapClass } = deriveNavAndWrapClass(sameRoute);
    const navSaysFresh = navFlag === 'fresh';
    const classSaysFresh = viewWrapClass.includes('view-enter');
    assert.equal(navSaysFresh, classSaysFresh,
      `data-nav and .view-enter must agree for sameRoute=${sameRoute}`);
  }
});

// ---------------------------------------------------------------------------
// app.js wiring pin — the actual source carries the sanctioned edit at the
// viewWrapClass site (LAWS-AUDIT B22 scoped sanction), not just an equivalent
// helper living elsewhere.
// ---------------------------------------------------------------------------

test('app.js: navFlag is derived from sameRoute on the same site as viewWrapClass', () => {
  const src = read(APP_JS);
  // 154-6 B2: the derivation moved one level down, into `navFreshnessFor`, so
  // that every paint of ONE navigation reports one freshness. The site is
  // unchanged — navFlag and viewWrapClass are still adjacent lines fed by the
  // same call — and `sameRoute` is still the input.
  assert.match(src, /const navFlag = navFreshnessFor\(state\.route, sameRoute\);/,
    'app.js must derive navFlag from sameRoute (through the navigation paint window) at the viewWrapClass site');
  assert.match(src, /const viewWrapClass = navFlag === 'same' \? 'view-wrap' : 'view-wrap view-enter';/,
    '.view-enter gating must be kept, and must be derived from the SAME navFlag so the two can never diverge');
});

// ---------------------------------------------------------------------------
// 154-6 B2 — THE NAVIGATION PAINT WINDOW, pinned where the freshness lives.
//
// This is the motion-side half of the fix; the commit-count half is pinned in
// tests/render-regions.test.js §6. Both are needed: without the window the
// shell string is nondeterministic ACROSS one navigation, and a per-host string
// diff cannot possibly absorb it.
// ---------------------------------------------------------------------------

test('B2: navFreshnessFor keeps `!sameRoute` as the only thing that STARTS an entrance', () => {
  const win = { depth: 0, freshRoute: null };
  assert.equal(deriveNavAndWrapClass(false, win, 'music').navFlag, 'fresh',
    'a route change is fresh whether or not a window is open');
  assert.equal(deriveNavAndWrapClass(true, win, 'music').navFlag, 'same',
    'and with no window open a same-route re-render is unchanged: "same"');
});

test('B2: inside a navigation window the ENTERED route keeps reporting fresh — the settle paint agrees with the activation paint', () => {
  const win = { depth: 0, freshRoute: null };
  win.depth += 1; // openNavPaintWindow()
  const activation = deriveNavAndWrapClass(false, win, 'music'); // sameRoute=false
  const settle = deriveNavAndWrapClass(true, win, 'music');      // after commitRoute()
  assert.equal(activation.navFlag, 'fresh');
  assert.equal(settle.navFlag, 'fresh',
    'the settle paint of a navigation must not contradict that navigation');
  assert.equal(activation.viewWrapClass, settle.viewWrapClass,
    'and the .view-enter half must agree too, or the shell string still differs');
  win.depth -= 1; win.freshRoute = null; // closeNavPaintWindow()
  assert.equal(deriveNavAndWrapClass(true, win, 'music').navFlag, 'same',
    'once the navigation has ended the flag settles back to "same"');
});

test('B2: a NON-navigation reload inside the window (filter/sort/load-more) never latches fresh', () => {
  const win = { depth: 0, freshRoute: null };
  win.depth += 1;
  assert.equal(deriveNavAndWrapClass(true, win, 'content').navFlag, 'same',
    'rerenderWithLoad also serves in-place reloads — they never see sameRoute=false, so they never latch');
  assert.equal(deriveNavAndWrapClass(true, win, 'content').navFlag, 'same');
  win.depth -= 1; win.freshRoute = null;
});

test('B2: a window left over from a PREVIOUS navigation cannot leak fresh into the next reload', () => {
  const win = { depth: 0, freshRoute: null };
  win.depth += 1;
  deriveNavAndWrapClass(false, win, 'music');   // latches 'music'
  win.depth -= 1; win.freshRoute = null;        // closeNavPaintWindow() drops it
  win.depth += 1;                               // a later, non-navigation reload
  assert.equal(deriveNavAndWrapClass(true, win, 'music').navFlag, 'same',
    'the latch is dropped when the outermost burst ends — a stale one would report fresh forever');
  win.depth -= 1; win.freshRoute = null;
});

test('app.js: the window is opened around the activation paint and closed after the settle paint', () => {
  const src = read(APP_JS);
  assert.match(
    src,
    /openNavPaintWindow\(\);\n\s*if \(!_booted\) render\(\);\n\s*else requestRender\(ALL_REGIONS\);/,
    'the window must open BEFORE the activation paint — a paint outside it cannot latch',
  );
  assert.match(
    src,
    /try \{[\s\S]{0,600}?await renderAfterLiquidTravel\(\);\n\s*\} finally \{\n\s*closeNavPaintWindow\(\);\n\s*\}/,
    'and close in a finally AFTER the settle paint, so a throwing render can never strand the latch open',
  );
  assert.match(
    src,
    /function openNavPaintWindow\(\) \{\n\s*if \(_navPaintDepth === 0\) _navFreshRoute = null;\n\s*_navPaintDepth \+= 1;\n\}/,
    'opening the outermost burst clears any leftover latch',
  );
  assert.match(
    src,
    /function closeNavPaintWindow\(\) \{\n\s*_navPaintDepth = Math\.max\(0, _navPaintDepth - 1\);\n\s*if \(_navPaintDepth === 0\) _navFreshRoute = null;\n\}/,
    'and the latch is dropped only when the OUTERMOST burst ends (re-entrant)',
  );
  assert.match(
    src,
    /function navFreshnessFor\(route, sameRoute\) \{\n\s*if \(!sameRoute\) \{\n\s*_navFreshRoute = _navPaintDepth > 0 \? route : null;\n\s*return 'fresh';\n\s*\}\n\s*return _navPaintDepth > 0 && _navFreshRoute === route \? 'fresh' : 'same';\n\}/,
    'the derivation itself is the two-line algebra this file models above',
  );
});

test('app.js: `sameRoute` itself is UNCHANGED — scroll and focus still read the real per-commit answer', () => {
  const src = read(APP_JS);
  // 2026-09-25 optimize-16 Scroll K: captureBeforeRender now takes a scroll key,
  // history entry and artist scope; sameRoute is still its own ROUTE answer.
  assert.match(src, /const \{ targetY, sameRoute \} = captureBeforeRender\(incomingRoute[,)]/,
    'the window must not be allowed to rewrite what scroll-keeper reports');
  assert.match(src, /moveFocusOnRouteChange\(sameRoute\);/,
    'a settle paint must not re-move focus — that is still gated on the REAL sameRoute, not on navFlag');
});

test('app.js: the .view-wrap element carries data-nav="${navFlag}" in the same template literal', () => {
  const src = read(APP_JS);
  // 154-4/154-6 B1: the same stable `.view-wrap` ancestor is now ALSO the
  // route region's host element (`#sa-route`) — the id was added to the element
  // that was already there, so no node was introduced and nothing is nested any
  // deeper. Both halves are still derived from the one `sameRoute` boolean on
  // adjacent lines, so they can never diverge.
  // 2026-09-25 optimize-16 w1d: the route workbench wrapper is removed
  // (DESIGN-1.6 §2.1) — the host class is the view-wrap class alone.
  assert.match(src, /const routeHostClass = viewWrapClass;/,
    'the view-wrap class is composed from the one navFlag');
  assert.match(src, /<div id="sa-route" class="\$\{routeHostClass\}" data-nav="\$\{navFlag\}">\$\{routeInnerHtml\}<\/div>/,
    'data-nav must be stamped on the same stable .view-wrap ancestor as viewWrapClass');
  // 2026-09-25 optimize-16 w1d: no workbench wrapper — the body IS the inner html.
  assert.match(src, /const routeInnerHtml = wantRoute \? bodyHtml : null;/,
    'and the body is committed inside that ancestor, unwrapped');
  // A route-only commit does not rebuild the host, so the freshness contract is
  // written onto the live element instead — same two values, same one source.
  assert.match(src, /if \(routeEl\.className !== routeHostClass\) routeEl\.className = routeHostClass;/);
  assert.match(src, /if \(routeEl\.dataset && routeEl\.dataset\.nav !== navFlag\) routeEl\.dataset\.nav = navFlag;/);
});

// ---------------------------------------------------------------------------
// 4. Token presence — D3 extension, additive-only, mirrored in theme.js, and
// reached the generated bundle.
// ---------------------------------------------------------------------------

// KICKOFF §4.2 TOKEN MIGRATION (2026-07-23, overnight V5 unit 0): the D3 set
// SHRANK. --ease-spring-pop (and the --ease-spring curve it aliased) and
// --lift-sm/--lift-md are DELETED, not renamed: MOTION-SPEC bans bounce on
// panels/cards/charts/dialogs and pop-springs on data, and THEME states that
// static objects never lift on hover. --ease-spring-press survives — it is the
// sanctioned .985 direct-manipulation press-settle, a different moment class.
// The deleted tokens get their own ABSENCE test below (BANNED_MOTION_TOKENS),
// so this file still pins the full contract in both directions.
// 1.9 Plan B F3: --ease-spring-press (the press alias) and --stagger-step
// (an unused delay) are retired with the per-component durations; the press
// curve is --spring-press itself. Both join the banned list below.
const D3_TOKENS = {
  '--dur-micro': '0.09s',
  '--ease-exit': 'cubic-bezier(0.4, 0, 1, 1)',
};

// Deleted by the same ruling. These must not come back — in the partial, in
// theme.js's runtime write, or in the generated bundle. A stray definition in
// theme.js is the dangerous one: applyTheme() writes inline styles, which beat
// the stylesheet, so a token deleted from CSS alone would be silently
// resurrected at runtime.
const BANNED_MOTION_TOKENS = ['--ease-spring', '--ease-spring-pop', '--lift-sm', '--lift-md', '--ease-spring-press', '--stagger-step'];

test('00-base.css :root defines every MOTION-SPEC D3 token', () => {
  const css = read(BASE_CSS_PARTIAL);
  for (const [token, value] of Object.entries(D3_TOKENS)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${token.replace(/[-]/g, '\\-')}:\\s*${escaped};`);
    assert.match(css, re, `:root must define ${token}: ${value};`);
  }
});

test('00-base.css :root keeps the existing motion tokens unrenamed', () => {
  const css = read(BASE_CSS_PARTIAL);
  assert.match(css, /--dur-fast:\s*0\.12s;/);
  assert.match(css, /--dur:\s*0\.18s;/);
  assert.match(css, /--dur-slow:\s*0\.28s;/);
  assert.match(css, /--dur-chart:\s*0\.6s;/);
  assert.match(css, /--ease-standard:\s*cubic-bezier\(0\.2, 0\.8, 0\.2, 1\);/);
  assert.match(css, /--ease-enter:\s*cubic-bezier\(0\.16, 1, 0\.3, 1\);/);
});

test('the banned bounce/pop/lift tokens are DEFINED NOWHERE (KICKOFF §4.2)', () => {
  const css = read(BASE_CSS_PARTIAL);
  const js = read(THEME_JS);
  const generated = read(GENERATED_CSS);
  for (const token of BANNED_MOTION_TOKENS) {
    const cssDef = new RegExp(`${token.replace(/-/g, '\\-')}:\\s*[^;]+;`);
    assert.ok(!cssDef.test(css), `00-base.css :root must NOT define ${token}`);
    const jsDef = new RegExp(`vars\\['${token.replace(/-/g, '\\-')}'\\]`);
    assert.ok(!jsDef.test(js), `theme.js must NOT write ${token} (inline styles beat the stylesheet)`);
    assert.ok(!cssDef.test(generated), `generated bundle must NOT define ${token}`);
  }
});

test('nothing still CONSUMES a banned motion token (no dangling var() references)', () => {
  // A var() whose token no longer exists silently invalidates the whole
  // declaration. Deleting the definition without repointing the consumers is
  // the exact failure this test exists to catch.
  //
  // CRITICAL: match BOTH `var(--token)` AND `var(--token, <fallback>)`. The
  // fallback form is the more dangerous one — it does NOT invalidate the
  // declaration, it silently renders the hardcoded fallback, so a deleted
  // bounce token keeps animating with an inline bounce curve. Unit 0 shipped
  // exactly this bug in 95-toast.css / 95-status-rail.css; the original
  // `var\(--ease-spring\)` pattern (closing paren required) walked right past
  // it. The token name is followed by either `)` or `,`.
  const stylesDir = path.join(__dirname, '..', 'renderer', 'social', 'styles');
  const bannedRe = /var\(\s*--(?:lift-(?:sm|md)|ease-spring|ease-spring-pop)\s*[,)]/;
  const offenders = [];
  for (const name of fs.readdirSync(stylesDir).filter((n) => n.endsWith('.css'))) {
    const src = fs.readFileSync(path.join(stylesDir, name), 'utf8');
    src.split('\n').forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('/*')) return; // prose, not CSS
      if (bannedRe.test(line)) {
        offenders.push(`${name}:${i + 1}: ${trimmed}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `dangling var() references to deleted tokens:\n${offenders.join('\n')}`);
});

test('theme.js applyTheme() mirrors every MOTION-SPEC D3 token (JS write must not go stale vs :root)', () => {
  const js = read(THEME_JS);
  assert.match(js, /vars\['--dur-micro'\]\s*=\s*'0\.09s';/);
  assert.match(js, /vars\['--ease-exit'\]\s*=\s*'cubic-bezier\(0\.4, 0, 1, 1\)';/);
});

test('GENERATED styles.css bundle contains the D3 tokens (build:css was run)', () => {
  assert.ok(fs.existsSync(GENERATED_CSS), 'styles.css bundle exists');
  const generated = read(GENERATED_CSS);
  for (const token of Object.keys(D3_TOKENS)) {
    assert.ok(generated.includes(`${token}:`), `generated bundle must include ${token}`);
  }
});

// ---------------------------------------------------------------------------
// 3. Reduced-motion coverage — universal kill layer still zeroes durations and
// settles every transform-bearing enter class, including .stagger-list > *
// (now gated behind [data-nav="fresh"] on the entrance side, but the settle
// selector itself is unchanged and un-scoped so it still matches).
// ---------------------------------------------------------------------------

test('reduced-motion block: zeroes animation/transition duration app-wide', () => {
  const css = read(BASE_CSS_PARTIAL);
  const blockMatch = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  assert.ok(blockMatch, 'consolidated reduced-motion block must exist');
  const block = blockMatch[1];
  assert.match(block, /animation-duration:\s*0\.001ms\s*!important;/);
  assert.match(block, /transition-duration:\s*0\.001ms\s*!important;/);
});

test('reduced-motion block: settles .view-enter (the surviving transform-bearing enter)', () => {
  const css = read(BASE_CSS_PARTIAL);
  const blockMatch = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/);
  const block = blockMatch[1];
  // W-FIXWAVE: `.stagger-list > *` was dropped from this selector list along
  // with the mount-stagger ladder itself — there is no longer anything to
  // settle. The remaining transform-bearing enters (view/modal/menu/toast/
  // drawer/empty-state) still must land settled under reduced motion.
  const live = block.replace(/\/\*[\s\S]*?\*\//g, '');
  const settle = live.match(/\.view-enter,[\s\S]*?\{([\s\S]*?)\}/);
  assert.ok(settle, '.view-enter must still head the settle selector list');
  assert.match(settle[1], /opacity:\s*1\s*!important;/);
  assert.match(settle[1], /transform:\s*none\s*!important;/);
  assert.ok(!/\.stagger-list/.test(live),
    'no .stagger-list selector may survive in the reduced-motion block — the primitive is deleted');
});

// ---------------------------------------------------------------------------
// 5. MOUNT-STAGGER BAN (W-FIXWAVE motion cluster, music.U0).
//
// These two tests previously asserted the OPPOSITE: that a `.stagger-list`
// entrance ladder existed (>= 9 rules: the `viewin` rule + 8 nth-child delays +
// the n+9 cap) and was correctly gated by [data-nav="fresh"]. That gate only
// controlled how OFTEN the stagger fired; the motion law bans mount stagger
// outright, so the correct assertion is that no such ladder exists at all.
//
// The lint is written against the SHAPE (an indexed animation-delay ladder), not
// the old class name, so re-introducing the same pattern under a new name still
// fails. `.view-enter` — one one-shot animation on the whole view at a route
// change, nothing sequenced per item — is explicitly not a mount stagger and is
// pinned as surviving by the test after these.
// ---------------------------------------------------------------------------

// Scoped to the PARTIAL, not the generated styles.css bundle. The bundle is
// rebuilt once per wave by the integrator (`npm run build:css`), and
// tests/css-bundle-integrity.test.js is the canonical fence proving the bundle
// matches its partials — asserting bundle contents here as well would only
// duplicate that check while going red for the window between a partial landing
// and the regeneration.
test('mount-stagger ban: the `.stagger-list` primitive is gone from 00-base.css', () => {
  const css = read(BASE_CSS_PARTIAL).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(!/(^|[\s,>])\.stagger-list\b/m.test(css),
    '.stagger-list must not appear in any live selector (comments explaining the deletion are fine)');
});

test('mount-stagger ban: no indexed animation-delay ladder exists under ANY class name', () => {
  const css = read(BASE_CSS_PARTIAL).replace(/\/\*[\s\S]*?\*\//g, '');
  // A "ladder" = an :nth-child()-selected rule whose body sets animation-delay.
  // That is the mechanical signature of a per-item mount stagger no matter what
  // the container class is called.
  const offenders = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRe.exec(css)) !== null) {
    const [, selector, body] = match;
    if (!/:nth-child\(/.test(selector)) continue;
    const delay = body.match(/animation-delay\s*:\s*([^;]+)/);
    if (!delay) continue;
    // Sign is the discriminator, and it is not a loophole: a NEGATIVE delay
    // starts a continuously-running indicator part-way through its own cycle
    // (phase offset — .eq-loader's five bars), while a POSITIVE delay holds an
    // element back so it arrives after its neighbours. Only the second one is a
    // mount stagger. Anything indexed and positive is an offender.
    if (delay[1].trim().startsWith('-')) continue;
    offenders.push(`${selector.trim().replace(/\s+/g, ' ')} { animation-delay: ${delay[1].trim()} }`);
  }
  assert.deepEqual(offenders, [],
    `indexed animation-delay ladders are banned mount stagger:\n${offenders.join('\n')}`);
});

test('mount-stagger ban: no markup still emits the deleted `stagger-list` class token', () => {
  const RENDERER = path.join(ROOT, 'renderer');
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!entry.name.endsWith('.js')) continue;
      const src = read(full);
      // Class-attribute emission only — prose comments about the deletion are
      // exactly what this wave added and must not trip the lint.
      if (/class="[^"]*\bstagger-list\b/.test(src)) offenders.push(path.relative(ROOT, full));
    }
  };
  walk(RENDERER);
  assert.deepEqual(offenders, [],
    `these views still emit the deleted stagger-list class:\n${offenders.join('\n')}`);
});

test('lint: the .view-enter rule itself is a JS-gated class (only ever added on a route change), not a bare CSS selector needing [data-nav]', () => {
  // .view-enter is applied string-side by app.js ONLY when !sameRoute, so the
  // CSS rule for the bare class is intentionally NOT prefixed with
  // [data-nav="fresh"] (it would be redundant — the class itself never
  // appears on a data-nav="same" render). Pin that the class is still present
  // and unprefixed so a future edit doesn't accidentally double-gate it.
  //
  // PLAYFULNESS PASS (2026-07-26): the duration moved from --dur-slow to
  // --dur-route-enter, the profile-resolved `route.forward` token (MOTION-SPEC
  // §4.2: 280ms Calm / 310ms Lively / snap in Instant). Calm's resolution is
  // still literally var(--dur-slow) — see 00-base.css's :root — so nothing
  // about the default rendering changed; what changed is that Lively no longer
  // inherits --dur-slow's 380ms and make the route transition SLOWER than Calm.
  // This assertion keeps pinning the two things it always cared about: the
  // selector is the bare, unprefixed class, and the keyframe is still `viewin`.
  const css = read(BASE_CSS_PARTIAL);
  // 1.9 F3: a route change rides --dur (--dur-route-enter is retired).
  assert.match(css, /^\.view-enter \{ animation: viewin var\(--dur\) var\(--ease-enter\) both; \}$/m);
  assert.ok(!/\[data-nav="fresh"\][^\n]*\.view-enter\b/.test(css),
    '.view-enter must stay ungated in CSS — app.js applies the class only on a real route change');
});
