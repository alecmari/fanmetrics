'use strict';

// U6.6 — SUBNAV CONVERGENCE.
//
// OWNER DIRECTIVE this unit answers to (2026-08-23, with screenshots, verbatim):
// "These are not currently liquid glass but need to be since they're
// navigation. and also exist in two completely different placings. One is
// centered, the other is right aligned. i prefer center aligned."
//
// The gates this file holds shut, in the order it walks them:
//
//   0 · THE ROUTE-BODY SCAN HOOK. Before this unit, glassScan() ran from two
//       CHROME hooks only, so a `.lg[data-glass]` element rendered by the
//       ROUTER was never mounted — and `.lg` declares a transparent background,
//       so it shipped as a see-through box. Every assertion below about a
//       capsule is worthless without this one.
//   1 · ALL FOUR SUBNAVS ARE REAL CAPSULES. The glass class set, `data-glass`,
//       the md rung, and the content hosted in `.lg__content`.
//   2 · THE TABLIST IS UNTOUCHED. The capsule is a WRAPPER: `role`,
//       `aria-selected`, the roving tabindex and the tab ids are byte-identical
//       to what the pinning suites already assert, because a `role="tablist"`
//       may host neither six layer divs nor a wrapper div.
//   3 · CENTRED ON EVERY ROUTE, and the one route with a sibling on its row
//       centres on the ROW rather than in the leftovers.
//   4 · THE TRAVEL IS REGISTERED, once per family, against the attribute pair
//       each control actually uses — no ARIA is bent to fit the engine.
//   5 · THE NO-JS FALLBACK SURVIVES per family: the handover is gated on
//       `[data-liquid="on"]`, which only JS writes.
//   6 · ONE SELECTED TREATMENT. The four indicators carry the same fill, and
//       nothing paints a second one under them.
//   7 · THE TIER-2 RECIPE IS RETIRED for the three promoted controls — two
//       backdrop-filters on one surface is the compounded pass 96-glass.css's
//       own rule forbids.
//
// Source-and-stylesheet assertions, deliberately: this repo has no jsdom, the
// capsule's whole contract is what the string renderers emit and what the
// cascade does with it, and both are exactly what a future edit would break.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, 'renderer', 'social', ...p);
const read = (p) => fs.readFileSync(p, 'utf8');
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

const APP = read(R('app.js'));
const MUSIC_VIEW = read(R('screens', 'music', 'view.js'));
const CONTENT_VIEW = read(R('screens', 'content', 'view.js'));
const CONTENT_FILTERS = read(R('screens', 'content', 'filters.js'));
const QUESTION_BAR = read(R('screens', 'explore', 'question-bar.js'));

const CSS_MUSIC = stripComments(read(R('styles', '20-music.css')));
const CSS_CONTENT = stripComments(read(R('styles', '20-content.css')));
const CSS_EXPLORE = stripComments(read(R('styles', '20-explore.css')));
const CSS_GLASS_RAW = read(R('styles', '96-glass.css'));
const CSS_GLASS = stripComments(CSS_GLASS_RAW);
const CSS_BUNDLE = stripComments(read(R('styles.css')));

async function loadFilters() {
  return import('file://' + R('screens', 'content', 'filters.js'));
}
async function loadQuestionBar() {
  return import('file://' + R('screens', 'explore', 'question-bar.js'));
}

// The declaration body of the FIRST rule whose selector list matches exactly,
// after whitespace normalisation (the shape tests/osb3-chrome-gap-css.test.js
// established for this codebase's flat, un-nested partials).
function ruleBody(css, selector) {
  const want = selector.replace(/\s+/g, ' ').trim();
  const re = new RegExp(
    want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\ /g, '\\s+') + '\\s*\\{',
  );
  const m = re.exec(css);
  if (!m) return null;
  const start = m.index + m[0].length;
  const end = css.indexOf('}', start);
  return end === -1 ? null : css.slice(start, end);
}

// The four families, each with the file that emits it, the container the engine
// is registered against, and the partial that owns its geometry.
const FAMILIES = [
  { name: 'Music · Streaming|Pitching', src: MUSIC_VIEW, id: 'music-xtabs', row: '.mus-subnav', css: CSS_MUSIC },
  // 1.9 Plan D Content Task 1: Content's Posts|Table|Calendar switch left the
  // `.xtabs` family for the kit K2 segmented in its page head (view.js
  // renderContentHead); see 'U6.6/2: Content is not an .xtabs user' below.
];

/* ═══════════════════════════════════════════════════════════════════════════
   0 · THE ROUTE-BODY SCAN HOOK — the prerequisite everything else rests on
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.6/0: app.js scans the route body for unmounted glass after every render', () => {
  // The post-swap block, identified by the two calls that already live there.
  // The direct activation-owned indicator call terminates this synchronous
  // post-swap block; the block it terminates is unchanged.
  const i = APP.indexOf('_transientAfterRender();');
  assert.ok(i > 0, 'the post-swap block still calls _transientAfterRender()');
  const j = APP.indexOf('syncLiquidIndicator(', i);
  assert.ok(j > i, 'the post-swap block still calls syncLiquidIndicator() after it');
  const between = APP.slice(i, j);
  assert.match(between, /glassScan\(\)/,
    'the route-body scan runs between them — a `.lg[data-glass]` rendered by the ROUTER is '
    + 'never reached by the chrome adopt burst or by _transientAfterRender()\'s early return, '
    + 'and `.lg` declares a transparent background, so an unscanned capsule is a see-through box');
});

test('U6.6/0: the route-body scan is synchronous, not deferred to a frame', () => {
  // W6-EXIT item 3 — same end-marker update as above (old, verbatim:
  //   const j = APP.indexOf('syncLiquidIndicator();', i);
  // ).
  const i = APP.indexOf('_transientAfterRender();');
  const j = APP.indexOf('syncLiquidIndicator(', i);
  const between = APP.slice(i, j);
  assert.doesNotMatch(between, /requestAnimationFrame|setTimeout|queueMicrotask/,
    'a scan one frame late is one frame of unpainted surface — the same reason '
    + '_transientAfterRender() states for its own synchronous call');
  assert.match(between, /try \{[^}]*glassScan\(\)[^}]*\} catch/,
    'the scan is guarded: the route must still render if the material cannot be mounted');
});

test('U6.6/0: glassScan is imported by app.js (the hook is a call, not a name)', () => {
  assert.match(APP, /import \{[^}]*\bglassScan\b[^}]*\} from '\.\/components\/glass\.js'/s,
    'glassScan comes from the one glass module, not a local re-declaration');
});

/* ═══════════════════════════════════════════════════════════════════════════
   1 · FOUR REAL CAPSULES
   ═══════════════════════════════════════════════════════════════════════════ */

for (const fam of FAMILIES) {
  test(`U6.6/1: ${fam.name} emits the glass capsule class set + data-glass`, () => {
    assert.match(fam.src, /class="xcap lg lg--chrome" data-glass/,
      'the capsule carries `.lg` (the engine\'s selector is `.lg[data-glass]`, never a bare '
      + 'attribute), `.lg--chrome` (the md rung — a chrome strip that carries small text), '
      + 'and the `data-glass` marker glassScan() looks for');
  });

  test(`U6.6/1: ${fam.name} hosts its tablist inside .lg__content`, () => {
    const i = fam.src.indexOf('class="xcap lg lg--chrome" data-glass');
    const window_ = fam.src.slice(i, i + 400);
    const c = window_.indexOf('lg__content');
    const t = window_.indexOf('role="tablist"');
    assert.ok(c > 0 && t > c,
      'the tablist is INSIDE `.lg__content` — mountGlass inserts its layers before '
      + 'firstElementChild, so content left outside the wrapper is painted over by the '
      + 'tint, gloss and rim at z3-z5');
  });
}

test('U6.6/1: Explore takes the same capsule around its own segmented trough', () => {
  assert.match(QUESTION_BAR, /class="xcap lg lg--chrome" data-glass/,
    'the one segmented sub-nav that was already centred still needed the material');
  const i = QUESTION_BAR.indexOf('class="xcap lg lg--chrome" data-glass');
  const w = QUESTION_BAR.slice(i, i + 400);
  assert.ok(w.indexOf('lg__content') > 0 && w.indexOf("class=\"xseg\"") > w.indexOf('lg__content'),
    'the trough is inside `.lg__content` like its three siblings');
});

test('U6.6/1: the capsule is declared once, structurally, in the glass file', () => {
  const body = ruleBody(CSS_GLASS, '.xcap');
  assert.ok(body != null, '`.xcap` has a rule in 96-glass.css');
  assert.match(body, /--g-radius:/,
    '`.lg` reads --g-radius for its own layers; a longhand alone would round the box and '
    + 'leave the six layers square');
  assert.match(body, /border-radius:/, '…and the UA reads the longhand for the box itself');
  assert.ok(ruleBody(CSS_GLASS, '.xcap > .lg__content') != null,
    'the content wrapper gets its layout here rather than four times over');
});

test('U6.6/1: the capsule never takes a rung that is not its own', () => {
  for (const src of [MUSIC_VIEW, CONTENT_VIEW, CONTENT_FILTERS, QUESTION_BAR]) {
    assert.doesNotMatch(src, /class="xcap[^"]*lg--frame/, 'a subnav is not a content card');
    assert.doesNotMatch(src, /class="xcap[^"]*lg--overlay/, 'a subnav is not a summoned surface');
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE TABLIST IS UNTOUCHED — the capsule is a wrapper, not a re-class
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.6/2: the promoted tablists keep the exact markup their pinning suites assert', async () => {
  // The class list on the tablist itself does NOT change — that is the whole
  // point of wrapping rather than re-classing, and it is why tests/
  // xtabs-keys.test.js, tests/screen-ctx-contract.test.js and tests/
  // content-screen.test.js needed no pin rewrites for this unit.
  assert.match(MUSIC_VIEW, /<div class="xtabs" id="\$\{SUBNAV_TABLIST_ID\}" role="tablist"/);
  // 2026-09-25 optimize-16 w2a1: the section switch is retired (no tablist in view.js).
  assert.doesNotMatch(CONTENT_VIEW, /role="tablist"/);
});

test('U6.6/2: Content is not an .xtabs user (1.9 Plan D Content Task 1: kit segmented in the page head)', async () => {
  assert.doesNotMatch(CONTENT_FILTERS, /class="xtabs"|registerTablist|content-xtabs/);
  assert.doesNotMatch(CONTENT_VIEW, /class="xtabs"|registerTablist/);
  const { renderContentFilterBar, initContentFilters } = await loadFilters();
  // 1.9 Plan D Content Task 4: the toolbar's only tablist is the kit Order
  // segmented (S1b), never a view tablist.
  const bar = renderContentFilterBar(initContentFilters(), {}, {});
  assert.doesNotMatch(bar, /class="xtabs"|aria-label="Content view"/);
  assert.equal((bar.match(/role="tablist"/g) || []).length, 1);
  assert.match(bar, /class="kit-seg kit-seg--sm" role="tablist" aria-label="Order"/);
});

test('U6.6/2: the only new child of a tablist is the aria-hidden indicator', () => {
  // Content's renderViewTabs carried this pin until 1.9 Plan D Content Task 1
  // moved Content to the kit segmented; Music's tablist keeps the contract.
  const at = MUSIC_VIEW.indexOf('role="tablist" aria-label="Music mode"');
  assert.ok(at > 0, 'the Music tablist is emitted');
  const after = MUSIC_VIEW.slice(MUSIC_VIEW.indexOf('>', at) + 1).trimStart();
  assert.ok(after.startsWith('<span class="tab-liquid" aria-hidden="true"></span>'),
    'the indicator is emitted, not conjured: liquid-indicator.js would create one a frame '
    + 'later, and the fill would flash at the wrong position on the frame the swap paints');
});

test('U6.6/2: Explore keeps role="group"/aria-pressed — the engine adapts, not the ARIA', async () => {
  const { renderSegments } = await loadQuestionBar();
  const html = renderSegments('audience');
  assert.match(html, /class="xseg" data-seg-index="\d" data-seg-count="\d" role="group"/);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /<span class="xseg-pill" aria-hidden="true"><\/span>/,
    'the pill U6.2 already called "the segment family\'s own liquid indicator" is the same '
    + 'element, same class, same aria-hidden — only the writer of its transform changed');
  assert.match(html, /class="xseg-wrap" aria-label="Explore segments"/,
    'the nav landmark the chassis test pins is unchanged');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · CENTRED ON EVERY ROUTE
   ═══════════════════════════════════════════════════════════════════════════ */



// OWNER AMENDMENT (2026-08-27, "keep always center left aligned") — Explore's
// rail is no longer centred by `justify-content: center` on `.xseg-wrap`; the
// 2026-08-27 "one fixed home" pass lifted the visible capsule (`.xcap`) out of
// that flex box entirely with `position: fixed` so its resolved position is
// identical on every segment (see 20-explore.css §1's own note). The centring
// mechanism moved with it: `top` is the exact midpoint between the chrome and
// the bottom of the viewport, and `transform: translateY(-50%)` recentres the
// capsule's own height on that point. This test now pins THAT mechanism
// instead of the retired flex one — Explore is still "the centred one," just
// centred a different way.
// 2026-09-24 optimize-16: U5 item 52 retired the viewport-fixed vertical rail
// (it read as a duplicate of the app's own left icon rail). The capsule is back
// in normal flow as a compact horizontal row on the canvas's 34px guide, and
// there is still ONE rule for it — no per-segment override.
test('U6.6/3: Explore\'s seat row is one in-flow row, identical on every segment', () => {
  const wrapBody = ruleBody(CSS_EXPLORE, '.expl-chassis .xseg-wrap');
  assert.ok(wrapBody != null);
  assert.match(wrapBody, /display:\s*flex/);
  const capBody = ruleBody(CSS_EXPLORE, '.expl-chassis .xseg-wrap > .xcap');
  assert.ok(capBody != null, 'the visible capsule has its own rule, scoped off .xseg-wrap');
  assert.doesNotMatch(capBody, /position:\s*fixed/, 'no longer a viewport-fixed rail');
  assert.doesNotMatch(CSS_EXPLORE, /\[data-explore-seg="[a-z]+"\]\s*\.xseg-wrap/,
    'no per-segment override of the seat row');
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · ONE REGISTRATION PER FAMILY
   ═══════════════════════════════════════════════════════════════════════════ */

const REGISTRATIONS = [
  { src: MUSIC_VIEW, file: 'screens/music/view.js', id: 'music-subnav', attr: 'aria-selected' },
  // 1.9 Plan D Content Task 1: Content registers no .xtabs tablist now.
  { src: QUESTION_BAR, file: 'screens/explore/question-bar.js', id: 'explore-segments', attr: 'aria-pressed' },
];

for (const reg of REGISTRATIONS) {
  test(`U6.6/4: ${reg.file} registers its tablist with the liquid engine`, () => {
    // 154-4/154-6 B1 (design point 5) added `liquidReadyAttr` to the SAME
    // import. It is the pre-stamp: the container is emitted already carrying
    // `[data-liquid="on"]`, so the opaque no-JS selected fill is never a fresh
    // node's first computed style and cannot be transitioned away as a flash.
    // Both names come from the one engine module, so the no-JS gate still means
    // exactly what it meant — "this build actually loaded the indicator".
    assert.match(reg.src, /import \{ registerTablist, liquidReadyAttr \} from ['"][^'"]*liquid-indicator\.js['"]/,
      'the engine is imported, so the registration runs when the screen module loads');
    assert.match(reg.src, /\$\{liquidReadyAttr\(\)\}|liquidReadyAttr\(\) \+/,
      'and the pre-stamp is spliced into the container tag this screen renders');
    const i = reg.src.indexOf('registerTablist({');
    assert.ok(i > 0, 'the call exists');
    const call = reg.src.slice(i, reg.src.indexOf('});', i));
    assert.ok(call.includes(`id: '${reg.id}'`), `the tablist is keyed '${reg.id}'`);
    assert.ok(call.includes(`currentAttr: '${reg.attr}'`),
      `the spec is overridden to ${reg.attr} — the engine defaults to aria-current/"page" `
      + 'because the shell\'s `#tabs` is a nav of links, and no markup is bent to fit it');
    assert.ok(call.includes("currentValue: 'true'"),
      'both halves of the pair are overridden, never one');
  });
}

test('U6.6/4: Explore registers its OWN item and indicator selectors', () => {
  const i = QUESTION_BAR.indexOf('registerTablist({');
  const call = QUESTION_BAR.slice(i, QUESTION_BAR.indexOf('});', i));
  // S9 · U4 (audit batch 1, Low advisory a) narrowed this to exclude the
  // disabled seats (`.xseg-tab.off`) from the tablist's own candidate query.
  assert.ok(call.includes("itemSelector: '.xseg-tab:not(.off)'"),
    '`.tab` is a reserved chrome hook this screen deliberately never claimed (U-50), and the '
    + 'disabled seats are excluded from the tablist item query (U4 advisory a)');
  assert.ok(call.includes("indicatorClass: 'xseg-pill'"),
    'the existing pill BECOMES the indicator rather than a second one being injected '
    + 'beside it — one moving fill per control');
});

test('U6.6/4: four families, four distinct registration ids', () => {
  const ids = REGISTRATIONS.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length,
    'the engine keys travel per tablist; a shared id would make a click in one subnav '
    + 'slide another');
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE NO-JS FALLBACK, PER FAMILY
   ═══════════════════════════════════════════════════════════════════════════ */

for (const fam of FAMILIES) {
  test(`U6.6/5: ${fam.name} keeps its pre-unit selected paint until JS hands over`, () => {
    const geom = ruleBody(fam.css, `${fam.row} .xtabs .tab-liquid`);
    assert.ok(geom != null, 'the indicator has a geometry rule in its own partial');
    assert.match(geom, /width:\s*0/, 'it is zero-width before the first sync');
    assert.match(geom, /opacity:\s*0/, '…and invisible, so it cannot paint a stray fill');
    const on = ruleBody(fam.css, `${fam.row} .xtabs[data-liquid="on"] .tab-liquid`);
    assert.ok(on != null && /opacity:\s*1/.test(on),
      'it appears ONLY under [data-liquid="on"], which components/liquid-indicator.js '
      + 'writes in the same synchronous pass that positions it — until then, and forever '
      + 'if the module never loads, the selected tab paints its own fill');
    const handover = ruleBody(fam.css, `${fam.row} .xtabs[data-liquid="on"] .tab[aria-selected="true"]`);
    assert.ok(handover != null && /background:\s*transparent/.test(handover),
      'and the tab withdraws its fill ONLY on the same gate — one extra attribute over the '
      + 'unconditional selected rule, so it wins on specificity rather than on file order');
  });
}

test('U6.6/5: Explore keeps its declarative travel as the fallback', () => {
  // OWNER RULING 10.6a (2026-08-27) — the segment row left the vertical stack
  // and became a slim vertical glass icon rail on Explore's left edge
  // (20-explore.css, question-bar.js's `renderSegments` registration gained
  // `axis: 'y'`). The fallback and the engine-handoff anchor moved from the
  // horizontal channel to the vertical one with it — translateX -> translateY,
  // left:0 -> top:0 — the same channel flip Settings' own vertical rail
  // already proves (`axis: 'y'`, screens/settings/rail.js). Nothing else this
  // test asserted (D-U50-1's no-DOM-read CSS-only fallback, the transform-
  // INLINE handoff mechanism) changed.
  // 2026-09-24 optimize-16: horizontal again (U5 item 52) — translateX / left:0.
  assert.match(CSS_EXPLORE, /\.expl-chassis \.xseg\[data-seg-index="1"\] \.xseg-pill \{\s*transform: translateX\(100%\);?\s*\}/,
    'the CSS-only travel U-50 ported (D-U50-1) stays — the engine writes transform INLINE, '
    + 'which outranks it, so the two can never both be the last word');
  const on = ruleBody(CSS_EXPLORE, '.expl-chassis .xseg[data-liquid="on"] .xseg-pill');
  assert.ok(on != null && /left:\s*0/.test(on),
    'the trough\'s 3px lip is handed to the engine when it is live: it measures each segment '
    + 'from the CONTAINER\'S top edge and translates the indicator from ITS OWN, so an '
    + 'already-inset pill would be drawn 3px down, every frame');
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · ONE SELECTED TREATMENT
   ═══════════════════════════════════════════════════════════════════════════ */

const CONVERGED_FILL = /color-mix\(in oklab, var\(--accent\) 14%, var\(--plane-control\)\)/;

test('U6.6/6: all four indicators carry the SAME fill', () => {
  for (const fam of FAMILIES) {
    const body = ruleBody(fam.css, `${fam.row} .xtabs .tab-liquid`);
    assert.match(body, CONVERGED_FILL, `${fam.name}'s indicator takes the converged fill`);
  }
  const pill = ruleBody(CSS_EXPLORE, '.expl-chassis .xseg-pill');
  assert.match(pill, CONVERGED_FILL,
    'Explore\'s pill was the "solid" of the owner\'s two screenshot styles — a full-strength '
    + '--accent slab. It converges on the tinted opaque plate its three siblings carry');
  assert.doesNotMatch(pill, /background:\s*var\(--accent\)\s*;/,
    'and the old fill is gone rather than shadowed');
});

test('U6.6/6: the converged fill is OPAQUE — a translucent fill on a translucent capsule is two veils', () => {
  const pill = ruleBody(CSS_EXPLORE, '.expl-chassis .xseg-pill');
  assert.doesNotMatch(pill, /var\(--accent-tint\)/,
    '--accent-tint is an alpha-0.10 colour; §2\'s Finder/Safari rule is why the tint is '
    + 'mixed into an opaque plane rung instead');
});

test('U6.6/6: the converged ink is --text, which is also what makes the travel safe', () => {
  // Two-selector list (`.on` and `.on:hover` take the same ink), so it is
  // located by its head and read to the closing brace.
  const oi = CSS_EXPLORE.indexOf('.expl-chassis .xseg-tab.on,');
  assert.ok(oi > 0, 'the selected-segment ink rule exists in 20-explore.css');
  const on = CSS_EXPLORE.slice(oi, CSS_EXPLORE.indexOf('}', oi));
  assert.ok(/color:\s*var\(--text\)/.test(on),
    '--accent-ink is derived against the FULL accent and is not the measured pair over a '
    + '14% tint of it');
  // Mid-travel the fill has left the incoming segment's box. `#tabs` needs a
  // dedicated travel-ink rule for that (its pair is --sel-ink on --sel); here
  // the selected ink and the hover ink are the same token, so there is nothing
  // to correct — and no such rule should exist.
  for (const css of [CSS_MUSIC, CSS_CONTENT, CSS_EXPLORE]) {
    assert.doesNotMatch(css, /data-liquid-travel="1"\][^{]*\.tab\[aria-selected="true"\]\s*\{[^}]*color:/,
      'no transient ink correction is needed or added — the selected and hover inks are '
      + 'already the same token on every one of these controls');
  }
});

test('U6.6/6: nothing paints a second ring or sheen under the indicator', () => {
  // Multi-line selector list, so it is located by its head and read to the
  // closing brace rather than matched as one normalised line.
  const head = ':is(.ctnt-subnav, .mus-subnav, .ctnt-tbar) .xtabs .tab-liquid,\n.expl-chassis .xseg-pill {';
  const ri = CSS_GLASS.indexOf(head);
  assert.ok(ri > 0, 'the shared ring/contact rule exists in the glass file');
  const ring = CSS_GLASS.slice(ri, CSS_GLASS.indexOf('}', ri));
  assert.match(ring, /inset 0 0 0 1px color-mix\(in oklab, var\(--accent\) 34%, transparent\)/,
    "U6.2's 34% accent inset ring, byte-identical, now drawn on the shape that moves");
  const off = ruleBody(CSS_GLASS,
    ':is(.ctnt-subnav, .mus-subnav, .ctnt-tbar) .xtabs[data-liquid="on"] .tab[aria-selected="true"]');
  assert.ok(off != null && /box-shadow:\s*none/.test(off),
    'the tab drops its own ring on the handover gate');
  assert.ok(CSS_GLASS.includes(
    ':is(.ctnt-subnav, .mus-subnav, .ctnt-tbar) .xtabs[data-liquid="on"] .tab[aria-selected="true"]::after'),
  'and its sheen with it — a pseudo left behind would decorate a fill that is no longer there');
});

test('U6.6/6: the glass file declares no transform for this unit either', () => {
  const i = CSS_GLASS_RAW.indexOf('SUBNAV CAPSULES') /* 2026-09-24 optimize-16 (C3): header renamed */;
  assert.ok(i >= 0, 'the U6.6 section exists');
  const section = stripComments(CSS_GLASS_RAW.slice(i));
  for (const banned of ['transform', 'transform-origin', 'translate', 'scale']) {
    assert.doesNotMatch(section, new RegExp(`(^|[;{])\\s*${banned}\\s*:`),
      `translate3d/scaleX are U6.1's engine's channels — \`${banned}\` declared here would `
      + 'be clobbered on the next travel or would fight it mid-flight');
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · THE TIER-2 RECIPE IS RETIRED FOR THE PROMOTED CONTROLS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.6/7: the three promoted controls left the Tier-2 control plane', () => {
  // The Tier-2 fill group is the ONE rule that declares `backdrop-filter:
  // var(--g2-filter)` on the control plane. A promoted control still listed
  // there would run a second backdrop-filter INSIDE the capsule's own — the
  // compounded pass 96-glass.css's own rule forbids, and the exact reason U5.9
  // removed `.pal-dialog` from these same groups.
  const i = CSS_GLASS.indexOf('--g2-filter: blur(');
  assert.ok(i > 0, 'the Tier-2 recipe still exists for its remaining members');
  const g2 = CSS_GLASS.slice(i);
  const fillRule = g2.slice(0, g2.indexOf('}', g2.indexOf('backdrop-filter: var(--g2-filter)')));
  for (const gone of ['.ctnt-subnav .xtabs', '.mus-subnav .xtabs', '.expl-chassis .xseg,']) {
    assert.ok(!fillRule.includes(gone), `${gone} no longer takes the Tier-2 fill`);
  }
  // release-18 glass audit: `.cnxb .cnx-fwrap` and `.dock` are content planes
  // and left the Tier-2 material too (they are opaque, see opt-w1d-u16).
  for (const kept of ['#cfg', '.expl-chassis .xq-chippop']) {
    assert.ok(fillRule.includes(kept), `${kept} is untouched — only the promoted controls moved`);
  }
  for (const gone of ['.cnxb .cnx-fwrap', '.dock,']) {
    assert.ok(!fillRule.includes(gone), `${gone} (content) no longer takes the Tier-2 material`);
  }
});

test('U6.6/7: they left the Tier-2 shadow and glass-off groups too', () => {
  assert.doesNotMatch(CSS_GLASS, /\.mus-subnav \.xtabs,\s*\n\.expl-chassis \.xseg \{ box-shadow/,
    '--elev-2 moved with the material: `.lg` casts its own resolver-driven shadow, and a '
    + 'restated flat one on the tablist inside would be a second shadow one layer in');
  assert.doesNotMatch(CSS_GLASS, /html\[data-glass="off"\] \.mus-subnav \.xtabs/,
    '`html[data-glass="off"] .lg` already gives every real capsule the opaque plate, the '
    + 'hairline and the flat elevation — a second --plane-control fill on the tablist would '
    + 'have been a plate on a plate');
});

test('U6.6/7: Content\'s toolbar capsule stopped painting its own plate', () => {
  const body = ruleBody(CSS_CONTENT, '.ctnt-tbar .xtabs');
  assert.ok(body != null);
  assert.doesNotMatch(body, /background:\s*var\(--sf-base\)/,
    'the last segmented sub-nav still describing its own surface — the material has one home');
  assert.doesNotMatch(body, /border:\s*1px solid var\(--rule\)/,
    'the hairline comes from the capsule now, as it does for its three siblings');
});

/* ═══════════════════════════════════════════════════════════════════════════
   8 · THE BUNDLE IS REBUILT
   ═══════════════════════════════════════════════════════════════════════════ */

