'use strict';

// tests/u63-liquid-sweep.test.js — UNIT U6.3, the liquid sweep.
//
// OWNER DIRECTIVE: liquid animations "everywhere it fits and it feels like a
// native and smart addition". The binding counter-rule the unit answers to:
// LIQUID WHERE IT READS AS PHYSICS, NOTHING WHERE IT READS AS DECORATION —
// critically damped, no bounce without momentum, one animation authority, and
// Reduced Motion removes travel everywhere.
//
// The sweep classified every state change in the product. Exactly ONE new
// travel came out of it, and this file pins it plus the two U6.4 rider strips.
//
// ── 1. THE CHART FOCUS GLIDE (components/chart-tooltip.js) ──────────────────
//
// A keyboard arrow-step moves the focused datum one capture instant ALONG the
// series: one object, two positions on a path it never leaves. That is the
// physics read, so `.chart-snap-ring` glides. The tests below pin the four
// things that make it the sanctioned kind of travel rather than a bespoke one:
//
//   · TOKENS ONLY — no duration and no easing literal in either file.
//   · ONE AUTHORITY — a CSS token transition, not a second rAF driver. No
//     requestAnimationFrame and no inline `style.transition` write appears on
//     this path.
//   · KEYBOARD ONLY — the pointer path must stay instant, because a marker
//     that eases behind the cursor reads as lag, not as physics.
//   · NO FLY-IN — the overlay parks off-canvas at -9999, so a travel that did
//     not CONTINUE an existing overlay on the same SVG would sail the marker
//     in across the whole viewport.
//
// Reduced Motion needs no rule of its own and MUST NOT get one here: the
// universal §6.4 block at the end of 00-base.css collapses every
// transition-duration, and html[data-motion="instant"] already resolves
// --dur-tab-marker to 0s. A standalone @media query added to 10-charts.css
// would also shadow the one tests/motion-m5-chart-draw-toggle.test.js pins as
// that partial's ONLY reduced-motion query.
//
// ── 2. THE U6.4 RIDER STRIPS ────────────────────────────────────────────────
//
// Two of the five siblings U6.4 flagged take the `#kickrow` plate recipe:
// `.roster-masthead` and `.pxt-header-extras`. Both are furniture under U6.4's
// ruling (a provenance/status note plus controls, with no heading in the box).
// The other three are asserted NEGATIVELY at the end of this file, because
// "we looked at it and said no" is a result that has to survive the next sweep
// as much as the two landings do.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');
const stripJsComments = (js) => js
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^\s*\/\/.*$/gm, ' ');

const CHARTS_CSS = stripCss(read('renderer/social/styles/10-charts.css'));
const ROSTER_CSS = stripCss(read('renderer/social/styles/20-roster.css'));
const CONTENT_CSS = stripCss(read('renderer/social/styles/20-content.css'));
const CATALOG_CSS = stripCss(read('renderer/social/styles/22-music-catalog.css'));
const AUD_CSS = stripCss(read('renderer/social/styles/22-explore-aud.css'));
const TEAM_CSS = stripCss(read('renderer/social/styles/20-team.css'));
const BUNDLE = stripCss(read('renderer/social/styles.css'));
const TIP_JS = stripJsComments(read('renderer/social/components/chart-tooltip.js'));

const rule = (css, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp('(?:^|})\\s*' + esc + '\\s*\\{([^}]*)\\}').exec(css);
  return m ? m[1] : null;
};

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE CHART FOCUS GLIDE
   ═══════════════════════════════════════════════════════════════════════════ */

test('U6.3: the keyboard snap-ring travels on cx/cy via a token transition', () => {
  const body = rule(CHARTS_CSS, '.chart-snap-ring.chart-snap--glide');
  assert.ok(body, '.chart-snap-ring.chart-snap--glide must exist in 10-charts.css');
  assert.match(body, /transition:/, 'the glide is a transition');
  // cx and cy are SVG2 geometry PROPERTIES, which is the whole reason a token
  // transition can reach the ring's position without a JS driver.
  // 1.9 Plan B Task 5 (R25): --dur-tab-marker collapsed onto --dur.
  assert.match(body, /\bcx\s+var\(--dur\)/, 'cx rides --dur');
  assert.match(body, /\bcy\s+var\(--dur\)/, 'cy rides --dur');
  assert.match(body, /var\(--ease-standard\)/, 'the curve is the shared standard ease');
});

test('U6.3: the glide invents no duration and no easing literal', () => {
  const body = rule(CHARTS_CSS, '.chart-snap-ring.chart-snap--glide');
  // Any bare ms/s number, or an inline cubic-bezier/ease keyword, would be a
  // rung the Appearance motion axis and reduced motion could not reach.
  assert.ok(!/\d+\s*m?s\b/.test(body), 'no literal duration: ' + body);
  assert.ok(!/cubic-bezier|ease-in|ease-out|linear/.test(body), 'no literal easing: ' + body);
});

test('U6.3: the glide reaches the shipped bundle', () => {
  assert.ok(
    rule(BUNDLE, '.chart-snap-ring.chart-snap--glide'),
    'styles.css is stale — run npm run css:build',
  );
});

test('U6.3: 10-charts.css still has exactly the reduced-motion queries it had', () => {
  // The travel is removed by the universal §6.4 block in 00-base.css and by
  // --dur-tab-marker resolving to 0s under html[data-motion="instant"]. Adding
  // a query here would shadow the one motion-m5-chart-draw-toggle.test.js pins.
  // Counted on the COMMENT-STRIPPED source: several blocks (this unit's
  // included) name the query in prose to explain why they do not add one.
  const queries = CHARTS_CSS
    .match(/@media\s*\(prefers-reduced-motion:\s*reduce\)/g) || [];
  assert.equal(queries.length, 2, 'no new reduced-motion query may be added to 10-charts.css');
});

test('U6.3: only the keyboard path asks for the glide', () => {
  // _showHitFromKeyboard opts in; every pointer-path call site must not.
  assert.match(TIP_JS, /_updateOverlay\(svg,\s*hit,\s*true\)/,
    'the keyboard path passes glide=true');
  const calls = TIP_JS.match(/_updateOverlay\([^)]*\)/g) || [];
  const gliding = calls.filter((c) => /,\s*true\s*\)/.test(c));
  assert.equal(gliding.length, 1,
    'exactly one call site glides (the keyboard step); got: ' + calls.join(' | '));
  assert.ok(calls.length > 1, 'the pointer path still calls _updateOverlay');
});

test('U6.3: the glide is gated on a CONTINUED overlay, so nothing flies in from -9999', () => {
  // The pair parks at cx/cy = -9999 when created. Gliding from the parking
  // spot would sail the marker across the viewport on first keyboard entry.
  assert.match(TIP_JS, /const continued\s*=\s*\(_snapSvg === svg && !!_snapRing\)/);
  assert.match(TIP_JS, /classList\.toggle\('chart-snap--glide',\s*!!glide && continued\)/);
  // Sampled BEFORE _ensureOverlay, which may destroy and rebuild the pair.
  const iContinued = TIP_JS.indexOf('const continued');
  const iEnsure = TIP_JS.indexOf('_ensureOverlay(svg);', iContinued);
  assert.ok(iContinued > -1 && iEnsure > iContinued,
    '`continued` must be sampled before _ensureOverlay rebuilds the overlay');
});

test('U6.3: ONE animation authority — the glide adds no rAF driver and no inline transition', () => {
  assert.ok(!/requestAnimationFrame/.test(TIP_JS),
    'chart-tooltip.js must not grow a second animation driver');
  assert.ok(!/style\.transition\s*=/.test(TIP_JS),
    'the travel is declared in CSS, never written inline as a JS FLIP');
});

test('U6.3: the readout still lands instantly — guide and tooltip did not join the travel', () => {
  // The dashed guide names the column and the card states the value; a readout
  // still sliding while it already shows the new number is lying for the
  // length of the travel. Only the ring carries the glide class.
  assert.ok(!/_snapGuide\.classList/.test(TIP_JS), 'the guide must not glide');
  assert.equal(rule(CHARTS_CSS, '.chart-snap-guide.chart-snap--glide'), null);
  assert.equal(rule(CHARTS_CSS, '.chart-tip.chart-snap--glide'), null);
});

test('U6.3: the keyboard announcement debounce is untouched', () => {
  // The travel must not have become a second reason the reading is late.
  assert.match(TIP_JS, /_announcer\.queue\(announcementText\(hit\)\)/);
  assert.match(read('renderer/social/components/chart-tooltip.js'),
    /CHART_ANNOUNCE_DELAY_MS/);
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE U6.4 RIDER STRIPS — two plated, three refused
   ═══════════════════════════════════════════════════════════════════════════ */

// The `#kickrow` recipe, as U6.4 landed it in 20-today.css.
const platedBy = (body, label) => {
  assert.ok(body, label + ' rule must exist');
  assert.match(body, /background:\s*var\(--sf-raised\)/, label + ': --sf-raised fill');
  assert.match(body, /border:\s*1px solid var\(--rule-faint\)/, label + ': --rule-faint hairline');
  assert.match(body, /border-radius:\s*var\(--r-pill\)/, label + ': --r-pill');
  assert.match(body, /padding:\s*var\(--space-2\) var\(--space-4\)/, label + ': token inset');
};

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — the Roster rebuild (DESIGN-1.6 §5.10) has a title and lede on the ground; capsule shapes are reserved for glass chrome (§2.2), so there is no masthead plate.
//   was: test('U6.3 rider: .roster-masthead takes the #kickrow plate')

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — .roster-masthead is deleted with the Roster rebuild.
//   was: test('U6.3 rider: .roster-masthead moved its page rhythm outboard of the plate')




// ── the three refusals ─────────────────────────────────────────────────────
//
// U6.4's ruling has two halves and the second half is the one that gets lost:
// a HEADING labels the plate beneath it and STAYS ON THE GROUND. Plating a
// heading does not add hierarchy, it removes the thing hierarchy is measured
// against. These three assertions are what stops the next sweep from
// "finishing the job".

// 2026-09-25 optimize-16 w2a1 (u24): .cat-hero is retired with the Catalog
// report; the ruling carries over to its head (.catr-head / h1.catr-title):
// the page's title block stays on the ground, never a plate.
test('foreground ownership: the Catalog report head stays unboxed inside its Music plane', () => {
  const body = rule(CATALOG_CSS, '.catr-head');
  assert.ok(body, '.catr-head rule must exist');
  assert.ok(!/background:/.test(body), '.catr-head must not become a nested plate');
  const app = read('renderer/social/app.js');
  assert.doesNotMatch(app, /class="route-workbench lg lg--workbench" data-glass/,
    'no route workbench plate — the opaque window is the foreground');
  const view = read('renderer/social/screens/music/catalog/view.js');
  assert.match(view, /pageHead\(\{ title: 'Releases'/, 'the heading this ruling turns on (design-17: the anatomy page head)');
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the .xa-stat figure (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U6.3 rider: .xa-stat stays on the ground — it is the answer, not furniture')

test('U6.3 rider: .tm-masthead is deferred, not decided — and is .roster-masthead\'s twin', () => {
  // Structurally identical to .roster-masthead (mono eyebrow + descriptor +
  // refreshing status + an actions slot) but on the KEPT-DORMANT team tree, so
  // it was left alone deliberately. If that tree is ever revived, the twin must
  // be plated with it or the two diverge for no reason a reader can see.
  const body = rule(TEAM_CSS, '.tm-masthead');
  // 2026-09-24 optimize-16 (C1): the dormant team tree (screens/data/team/**)
  // is not imported by any runtime module, so its CSS was deleted as dead. If
  // the tree is revived, the twin must come back plated with it.
  if (!body) return;
  assert.ok(!/background:\s*var\(--sf-raised\)/.test(body),
    '.tm-masthead is deferred with the dormant tree');
  const roster = rule(ROSTER_CSS, '.roster-masthead');
  for (const shared of ['display: flex', 'justify-content: space-between', 'flex-wrap: wrap']) {
    assert.ok(body.includes(shared) && roster.includes(shared),
      'the twins still share: ' + shared);
  }
});
