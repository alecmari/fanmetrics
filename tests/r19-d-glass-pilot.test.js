'use strict';

// r19-d-glass-pilot.test.js — 1.9 Plan D, glass Tasks 1 to 5: the rules a
// person's window gets from the Liquid Glass pilot (components/glass-pilot.js
// injects its own <style>, exported as PILOT_CSS) and the forced-colours pause.
//
// rule(css, selector) returns the declaration text of the FIRST top-level rule
// whose selector is exactly `selector` (rules inside @media and other at-rule
// blocks are skipped), comments stripped and whitespace collapsed; it fails
// when no such rule exists. mediaBlock(css, query) returns the text inside the
// first `@media <query> { … }` block.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const PILOT_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'glass-pilot.js');
let counter = 0;
const loadPilot = () => import(PILOT_URL + '?bust=' + Date.now() + '-' + (++counter));

const collapse = (s) => s.replace(/\s+/g, ' ').trim();
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// Top-level blocks as [prelude, body] pairs.
function blocks(css) {
  const src = stripComments(String(css));
  const out = [];
  let depth = 0;
  let start = 0;
  let prelude = '';
  let bodyStart = 0;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') {
      if (depth === 0) { prelude = src.slice(start, i); bodyStart = i + 1; }
      depth += 1;
    } else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        out.push([collapse(prelude), src.slice(bodyStart, i)]);
        start = i + 1;
      }
    } else if (c === ';' && depth === 0) {
      start = i + 1; // a statement at-rule, e.g. @import
    }
  }
  return out;
}

function rule(css, selector) {
  const hit = blocks(css).find(([p]) => !p.startsWith('@') && p === selector);
  assert.ok(hit, `no top-level rule "${selector}"`);
  return collapse(hit[1]);
}

function mediaBlock(css, query) {
  const want = collapse('@media ' + query);
  const hit = blocks(css).find(([p]) => p === want);
  assert.ok(hit, `no block "${want}"`);
  return collapse(hit[1]);
}

/* ── Task 1 ─────────────────────────────────────────────────────────────── */

test('M3: under the pilot the classic group lens is hidden (one rim on Journal, Ask, Bell, avatar)', async () => {
  const { PILOT_CSS } = await loadPilot();
  assert.equal(rule(PILOT_CSS, 'html[data-glass-pilot="on"] #chrome .lg-group__lens'), 'display: none !important;');
});

test('C1: at rest the toolbar frost carries no blur pass; scrolled it still ramps in', async () => {
  const { PILOT_CSS } = await loadPilot();
  assert.match(rule(PILOT_CSS, 'html:not([data-scrolled="1"]) #lgp-frost'),
    /^-webkit-backdrop-filter: none; backdrop-filter: none;/);
  assert.equal(rule(PILOT_CSS, 'html[data-scrolled="1"] #lgp-frost'), '--lgp-veil: 1;');
  assert.match(rule(PILOT_CSS, '#lgp-frost'), /backdrop-filter: blur\(calc\(var\(--lgp-veil\) \* 8px \+ \.01px\)\)/);
  assert.match(rule(PILOT_CSS, '#lgp-band'), /backdrop-filter: blur\(\.01px\)/, 'the band still samples for the library');
});

test('GLASS-8 fault 2: back at the top the frost blur fades out with its tint, then drops its filter', async () => {
  const { PILOT_CSS } = await loadPilot();
  // The frost's own transition: the veil, 280ms on --ease-standard.
  assert.match(rule(PILOT_CSS, '#lgp-frost'), /transition: --lgp-veil 280ms var\(--ease-standard\);/);
  // Going to rest, the filter transitions too, on the same duration and curve
  // (the lists repeat), ending at none: no blur pass at rest.
  assert.equal(rule(PILOT_CSS, 'html:not([data-scrolled="1"]) #lgp-frost'),
    '-webkit-backdrop-filter: none; backdrop-filter: none; transition-property: --lgp-veil, backdrop-filter;');
  // Going to scrolled, only the veil transitions (the blur follows the veil).
  assert.equal(rule(PILOT_CSS, 'html[data-scrolled="1"] #lgp-frost'), '--lgp-veil: 1;');
  // Fades only, Instant and Reduce Motion: the blur change is immediate.
  assert.equal(rule(PILOT_CSS, 'html:is([data-motion="instant"], [data-motion="reduced"]):not([data-scrolled="1"]) #lgp-frost'),
    'transition-property: --lgp-veil;');
  assert.ok(blocks(PILOT_CSS).some(([p, b]) => p === '@media (prefers-reduced-motion: reduce)'
    && /html:not\(\[data-scrolled="1"\]\) #lgp-frost \{ transition-property: --lgp-veil; \}/.test(collapse(b))));
});

/* ── Task 2 ─────────────────────────────────────────────────────────────── */

test('M2: the pilot slab follows Tinted | Clear, and Tinted keeps today\'s pixels', async () => {
  const { PILOT_CSS } = await loadPilot();
  assert.match(rule(PILOT_CSS, '#lgp-under'),
    /background: color-mix\(in oklab, var\(--sf-raised\) var\(--lgp-under-a, 78%\), transparent\);/);
  assert.match(rule(PILOT_CSS, '#lgp-under'), /backdrop-filter: blur\(22px\) saturate\(1\.5\);/, 'blur unchanged');
  assert.equal(rule(PILOT_CSS, 'html'), '--lgp-under-a: 78%;', 'Daylight Tinted: today\'s 78%');
  assert.equal(rule(PILOT_CSS, 'html[data-mode="dark"]'), '--lgp-under-a: 84%;', 'Dusk and Midnight Tinted: today\'s 84%');
  assert.equal(rule(PILOT_CSS, 'html[data-chrome-tint="clear"]'), '--lgp-under-a: 56%;');
  assert.equal(rule(PILOT_CSS, 'html[data-mode="dark"][data-chrome-tint="clear"]'), '--lgp-under-a: 62%;');
  assert.doesNotMatch(PILOT_CSS, /var\(--sf-raised\) 84%/, 'no fixed dark slab left');
});

test('GLASS-8 fault 1: at Clear the wash shows behind the slab, only inside the slab, on the slab\'s spring', async () => {
  const { PILOT_CSS } = await loadPilot();
  const C = 'html[data-glass-pilot="on"][data-chrome-tint="clear"]';
  // Tinted keeps the one flat window surface (owner, round 3).
  assert.equal(rule(PILOT_CSS, 'html[data-glass-pilot="on"] #ambient'), 'visibility: hidden !important;');
  assert.equal(rule(PILOT_CSS, 'html[data-glass-pilot="on"] body'), 'background: var(--sf-base) !important;');
  // Clear: #ambient is the window ground again (its own --sf-base), body is
  // see-through as without the pilot, and only the wash and grain are clipped
  // to exactly the slab's shape.
  assert.equal(rule(PILOT_CSS, C + ' #ambient'), 'visibility: visible !important;');
  assert.equal(rule(PILOT_CSS, C + ' body'), 'background: transparent !important;');
  const wash = rule(PILOT_CSS, C + ' #ambient > .amb-layer, ' + C + ' #ambient::after');
  const slab = rule(PILOT_CSS, '#lgp-under');
  const slabClip = slab.match(/clip-path: ([^;]+);/)[1];
  const [ms, ...curve] = slab.match(/transition: clip-path ([^;]+);/)[1].split(' ');
  assert.ok(wash.includes('clip-path: ' + slabClip + ';'), 'the same clip as the slab: ' + wash);
  assert.match(wash, /transition-property: opacity, clip-path;/, 'the layers keep their crossfade');
  assert.ok(wash.includes('transition-duration: var(--dur-slow), ' + ms + ';'), 'clip travels with the slab');
  assert.ok(wash.includes('transition-timing-function: var(--ease-standard), ' + curve.join(' ') + ';'), 'on the slab\'s curve');
  // Motion: the clip follows the slab's own reduced-motion and Motion rules
  // (the reduced-motion block comes later in source order, so it wins).
  const all = blocks(PILOT_CSS);
  const at = all.findIndex(([p]) => p === C + ' #ambient > .amb-layer, ' + C + ' #ambient::after');
  assert.ok(all.some(([p, b], i) => i > at && p === '@media (prefers-reduced-motion: reduce)'
    && collapse(b).includes(C + ' #ambient > .amb-layer, ' + C + ' #ambient::after { transition-duration: var(--dur-fast), 1ms; }')));
  const M = C + ':is([data-motion="instant"], [data-motion="reduced"])';
  assert.equal(rule(PILOT_CSS, M + ' #ambient > .amb-layer, ' + M + ' #ambient::after'), 'transition-property: opacity;');
});

/* ── Task 3 ─────────────────────────────────────────────────────────────── */

test('S3, S4: dark rim has a lit lip at .22, a dark ring under the hairline, and a .08 wash; light is unchanged', async () => {
  const { PILOT_CSS } = await loadPilot();
  const dark = rule(PILOT_CSS, 'html[data-mode="dark"] #lgp-rim');
  assert.match(dark, /inset 0 1px 0 rgb\(255 255 255 \/ \.22\), inset 0 0 0 \.5px rgb\(255 255 255 \/ \.08\), inset 0 0 0 1px rgb\(0 0 0 \/ \.32\),/);
  assert.match(dark, /rgb\(255 255 255 \/ \.08\), rgb\(255 255 255 \/ 0\) 120px\)/);
  const light = rule(PILOT_CSS, '#lgp-rim');
  assert.match(light, /inset 0 1px 0 rgb\(255 255 255 \/ \.9\), inset 0 0 0 \.5px rgb\(0 0 0 \/ \.06\),/, 'light edge stays');
});

test('S5: the rim recedes to .7 when the window is inactive, with no fade under reduced motion', async () => {
  const { PILOT_CSS } = await loadPilot();
  assert.equal(rule(PILOT_CSS, 'html[data-window="inactive"] #lgp-rim'), 'opacity: .7;');
  assert.match(rule(PILOT_CSS, '#lgp-rim'), /, opacity var\(--dur\) var\(--ease\);/);
  assert.match(mediaBlock(PILOT_CSS, '(prefers-reduced-motion: reduce)'), /#lgp-rim \{ transition-property: width, top; \}/);
  assert.match(PILOT_CSS, /html:is\(\[data-motion="instant"\], \[data-motion="reduced"\]\) :is\(#lgp-under, #lgp-rim\) \{ transition: none !important; \}/);
});

/* ── Task 4 ─────────────────────────────────────────────────────────────── */

const { FakeDocument, h, makeLocalStorage, setGlobals } = require('./helpers/glass-pilot-dom');
const tick = () => new Promise((r) => setTimeout(r, 0));
const OWNED = ['lgp', 'lgp-under', 'lgp-rim', 'lgp-frost', 'lgp-band'];
const FORCED = '(forced-colors: active)';

// As glass-pilot-state.test.js's setup, plus a matchMedia that keeps one
// object per query and records its listeners. navigator.gpu reads are counted:
// a read means the pilot tried to load the library.
function setup({ forced = false, gpu } = {}) {
  const doc = new FakeDocument();
  doc.body.appendChild(h(doc, 'div', { id: 'sidebar' }));
  const listeners = [];
  const removed = [];
  const queries = new Map();
  const mq = (q) => {
    let o = queries.get(q);
    if (!o) {
      o = {
        matches: q === FORCED ? forced : false,
        media: q,
        addEventListener(type, fn) { listeners.push([q, type, fn]); },
        removeEventListener(type, fn) { removed.push([q, type, fn]); },
      };
      queries.set(q, o);
    }
    return o;
  };
  let reads = 0;
  const nav = {};
  Object.defineProperty(nav, 'gpu', { get() { reads += 1; return gpu; } });
  const origWarn = console.warn;
  console.warn = () => {};
  const restore = setGlobals({
    document: doc,
    localStorage: makeLocalStorage(),
    navigator: nav,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    matchMedia: (q) => mq(q),
  });
  return {
    doc, listeners, removed,
    forced: mq(FORCED),
    reads: () => reads,
    done() { console.warn = origWarn; restore(); },
  };
}

function assertCleanDom(doc) {
  assert.equal(doc.documentElement.getAttribute('data-glass-pilot'), null);
  for (const id of OWNED) assert.equal(doc.getElementById(id), null, '#' + id + ' must be absent');
}

const forcedChange = (env) => env.listeners.filter(([q, t]) => q === FORCED && t === 'change');

test('S6: forced colours pause the pilot without loading the library', async () => {
  const env = setup({ forced: true });
  try {
    const m = await loadPilot();
    m.setGlassPilot(true); await tick(); await tick();
    assert.equal(env.reads(), 0);
    assert.equal(m.glassPilotState(), 'paused');
    assertCleanDom(env.doc);
  } finally { env.done(); }
});

test('review focus 5: turning forced colours off re-syncs without a reload; switching the pilot off drops the listener', async () => {
  const env = setup({ forced: true });
  try {
    const m = await loadPilot();
    m.setGlassPilot(true); await tick(); await tick();
    assert.equal(m.glassPilotState(), 'paused');
    assert.equal(forcedChange(env).length, 1, 'one change listener on (forced-colors: active)');
    m.syncGlassPilot(); // the shell syncs after every route: still one listener
    assert.equal(forcedChange(env).length, 1);
    env.forced.matches = false;
    forcedChange(env)[0][2](); await tick(); await tick();
    assert.equal(env.reads(), 1, 'the pilot tried to come back (the stub has no GPU, so it then falls back)');
    m.setGlassPilot(false);
    const gone = env.removed.filter(([q, t]) => q === FORCED && t === 'change');
    assert.equal(gone.length, 1);
    assert.equal(gone[0][2], forcedChange(env)[0][2], 'the same listener is removed');
  } finally { env.done(); }
});

test('review focus 5: forced colours switched on while the app is open pause the pilot, and off resumes it', async () => {
  // A GPU whose adapter never answers keeps the pilot in 'loading' without a
  // vendor import. The stub cannot draw the pilot (no WebGPU), so the root
  // carries data-glass-pilot="on" as a stand-in for a drawn pilot: only a
  // re-sync on the change event takes it down.
  const env = setup({ forced: false, gpu: { requestAdapter: () => new Promise(() => {}) } });
  try {
    const m = await loadPilot();
    m.setGlassPilot(true); await tick();
    assert.equal(m.glassPilotState(), 'loading');
    assert.ok(env.reads() > 0, 'the library load started');
    assert.equal(forcedChange(env).length, 1, 'one change listener on (forced-colors: active)');
    env.doc.documentElement.setAttribute('data-glass-pilot', 'on');

    env.forced.matches = true; forcedChange(env)[0][2](); await tick();
    assert.equal(m.glassPilotState(), 'paused');
    assert.equal(env.doc.documentElement.getAttribute('data-glass-pilot'), null, 'the change event tore the pilot down');
    assert.equal(forcedChange(env).length, 1, 'still one listener while paused');

    env.forced.matches = false; forcedChange(env)[0][2](); await tick();
    assert.equal(m.glassPilotState(), 'loading', 'resumed: back to loading, no reload');
    assert.equal(forcedChange(env).length, 1, 'still one listener after resuming');
    m.setGlassPilot(false);
  } finally { env.done(); }
});

/* ── Task 5 ─────────────────────────────────────────────────────────────── */

test('S7: once scrolled the toolbar frost holds at least 72% of the window colour at the capsule line', async () => {
  const { PILOT_CSS } = await loadPilot();
  const f = rule(PILOT_CSS, '#lgp-frost');
  assert.match(f, /var\(--sf-base\) calc\(var\(--lgp-veil\) \* 86%\), transparent\) 0,/);
  assert.match(f, /var\(--sf-base\) calc\(var\(--lgp-veil\) \* 72%\), transparent\) 70%,/);
  assert.match(f, /var\(--sf-base\) calc\(var\(--lgp-veil\) \* 24%\), transparent\) 100%\)/);
});
