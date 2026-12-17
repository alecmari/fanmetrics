'use strict';

// U5.1 — Substrate-derived edge colour, and the Wave 5 token contract.
// Audit §8 improvement 1.
//
// THE CLAIM UNDER TEST: the narrow rim, the 2-4px inner bloom and the contact
// shadow of every `.lg` surface take one or two hues from the ACTIVE backdrop
// wells, rather than from a fixed palette. Three audit acceptance gates hang
// off that claim, and all three are checked here as far as they can be checked
// statically:
//
//   · "Neutral substrate produces neutral glass — no unexplained spectral
//     fringe."  →  every quiet colourway resolves --g-edge-c to exactly 0 and
//     --g-edge-neutral to 1, and there is no third hue anywhere in the CSS.
//   · "A colorful contour crossing the rim creates a related local hue, not a
//     fixed spectrum."  →  a chromatic colourway resolves --g-edge-h to ITS
//     OWN well hue and a non-zero chroma; nothing in the stylesheet names a
//     literal hue for the rim.
//   · "Reduced Transparency disables displacement, ambient chroma, and moving
//     light."  →  data-glass="off" zeroes every edge alpha and chroma, and the
//     moving-light token U5.4 will read is inert at 0.
//
// The fourth gate — that Increase Contrast REMOVES the decoration rather than
// merely capping it — is the one place this unit deliberately departs from the
// resolver's usual "cap, don't kill" treatment, so it gets its own test.
//
// The live capture set (the Appearance popover over four backdrop characters ×
// light/dark) is NOT here: it is deferred to the wave capture matrix.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

/* ═══════════════════════════════════════════════════════════════════════════
   A MINIMAL DOM

   glass.js needs four things and nothing else: a documentElement with a style
   map and a dataset, getComputedStyle over that element, matchMedia, and a
   body to hang the <defs> host off. Layout is never simulated — no element in
   this test carries `.lg`, so the map generator and the area budget are never
   reached.

   THE MEDIA QUERIES ARE LIVE OBJECTS ON PURPOSE. initGlass binds mqTrans and
   mqContrast exactly once, on first boot, and the module is cached for the
   whole test file — so a stub that returned a frozen `matches` could never be
   flipped again. These read a mutable state object through a getter, which is
   also what a real MediaQueryList does.
   ═══════════════════════════════════════════════════════════════════════════ */

const MQ = { transparency: false, contrast: false };

function makeStyle() {
  const props = new Map();
  return {
    props,
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
  };
}

function makeNode(tag, attrs) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, attrs),
    style: makeStyle(),
    children: [],
    appendChild(c) { this.children.push(c); return c; },
    insertBefore(c) { this.children.unshift(c); return c; },
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    setAttributeNS(_ns, k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
  };
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  node.dataset = new Proxy({}, {
    get: (_t, k) => (typeof k === 'string' ? node.attrs[dashed(k)] : undefined),
    set: (_t, k, v) => { node.attrs[dashed(k)] = String(v); return true; },
    has: (_t, k) => Object.prototype.hasOwnProperty.call(node.attrs, dashed(k)),
    deleteProperty: (_t, k) => { delete node.attrs[dashed(k)]; return true; },
    ownKeys: () => Object.keys(node.attrs).filter((k) => k.startsWith('data-')),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  return node;
}

// `sheet` stands in for what the cascade would have resolved: 00-base.css's
// fallbacks plus whatever backdrop.js's applySubstrateColor wrote inline. The
// inline style always wins, exactly as it does in a browser.
function installDom(opts) {
  const o = opts || {};
  const docEl = makeNode('html', { 'data-mode': o.mode || 'light' });
  const sheet = new Map(Object.entries(o.sheet || {}));
  const doc = {
    documentElement: docEl,
    body: makeNode('body'),
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    querySelector() { return null; },
    querySelectorAll() { return []; },
    getElementById() { return null; },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.getComputedStyle = (el) => ({
    getPropertyValue: (k) => {
      const inline = el && el.style ? el.style.getPropertyValue(k) : '';
      if (inline !== '' && inline != null) return inline;
      return sheet.has(k) ? sheet.get(k) : '';
    },
  });
  globalThis.CSS = { supports: () => true };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 0; };
  globalThis.matchMedia = (q) => ({
    get matches() {
      if (/reduced-transparency/.test(q)) return MQ.transparency;
      if (/prefers-contrast/.test(q)) return MQ.contrast;
      return false;
    },
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  });
  return docEl;
}

// Seed the four wells the way backdrop.js writes them: hue to one decimal,
// chroma to four. Wells 3 and 4 are seeded with a deliberately LOUD, unrelated
// hue in the neutral cases — if anything downstream ever reached past well 2,
// these are the values that would leak and the neutrality assertions would
// fail loudly instead of quietly passing.
function wellSheet(w1, w2) {
  return {
    '--bd-h1': String(w1.h),
    '--bd-c1': String(w1.c),
    '--bd-h2': String(w2.h),
    '--bd-c2': String(w2.c),
    '--bd-h3': '12',
    '--bd-c3': '0.3000',
    '--bd-h4': '300',
    '--bd-c4': '0.3000',
  };
}

// Every `oklch(...)` in a stylesheet, brace-balanced. A flat regex cannot do
// this: these stops contain nested var() and calc() calls, so `[^)]*` stops at
// the first inner paren and silently matches nothing at all — which would make
// the assertion below pass vacuously the day someone deletes the stops.
function oklchStops(css) {
  const out = [];
  const re = /oklch\(/g;
  let m;
  while ((m = re.exec(css))) {
    let depth = 0;
    for (let i = m.index + 5; i < css.length; i++) {
      if (css[i] === '(') depth++;
      else if (css[i] === ')') {
        depth--;
        if (depth === 0) { out.push(css.slice(m.index, i + 1)); break; }
      }
    }
  }
  return out;
}

const num = (docEl, k) => parseFloat(docEl.style.getPropertyValue(k));
const raw = (docEl, k) => docEl.style.getPropertyValue(k);

async function glassMod() {
  return import('../renderer/social/components/glass.js');
}

// A fresh resolve: install a DOM over the given substrate, set the level, and
// hand back the root so its resolved tokens can be read.
async function resolve(opts) {
  const docEl = installDom(opts);
  const g = await glassMod();
  g.initGlass({ level: opts && opts.level != null ? opts.level : g.GLASS_STANDARD });
  g.setGlassLevel(opts && opts.level != null ? opts.level : g.GLASS_STANDARD);
  return docEl;
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · NEUTRAL SUBSTRATE ⇒ NEUTRAL GLASS

   Every quiet colourway in the product, read from backdrop.js's own table so
   the test tracks the real numbers rather than a copy of them that can drift.
   ═══════════════════════════════════════════════════════════════════════════ */

const QUIET = ['slate', 'ash', 'graphite', 'linen', 'bone', 'mist', 'blush'];
const CHROMATIC = ['borealis', 'sodium', 'current', 'rosewood', 'meadow', 'tide',
  'clay', 'orchid', 'midnight', 'umber', 'verdigris'];

async function colourway(id) {
  const bd = await import('../renderer/social/components/backdrop.js');
  for (const family of Object.values(bd.BD_COLORWAYS)) {
    const hit = family.find((c) => c.id === id);
    if (hit) return hit;
  }
  throw new Error(`no colourway ${id}`);
}

test('U5.1 gate — a neutral substrate produces neutral glass, with no spectral fringe', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  for (const id of QUIET) {
    const cw = await colourway(id);
    const w1 = cw.wells[0];
    const w2 = cw.wells[1] || cw.wells[0];
    for (const mode of ['light', 'dark']) {
      const docEl = await resolve({ mode, sheet: wellSheet(w1, w2) });
      assert.equal(
        raw(docEl, '--g-edge-neutral'), '1',
        `${id}/${mode}: chroma ${w1.c}/${w2.c} is under the .05 neutral threshold, so the substrate reports neutral`,
      );
      assert.equal(num(docEl, '--g-edge-c'), 0, `${id}/${mode}: the primary edge chroma is exactly zero, not merely small`);
      assert.equal(num(docEl, '--g-edge-c2'), 0, `${id}/${mode}: and so is the secondary`);
      // The rim still EXISTS — neutral glass is not absent glass.
      assert.ok(num(docEl, '--g-edge-a') > 0, `${id}/${mode}: a neutral substrate loses its hue, not its edge`);
    }
  }
});

test('U5.1 — the neutral threshold is read from the LOUDER of the two wells', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  // A quiet first well beside a chromatic second one is not a neutral
  // substrate, and must not be reported as one.
  const docEl = await resolve({ mode: 'dark', sheet: wellSheet({ h: 255, c: 0.03 }, { h: 168, c: 0.15 }) });
  assert.equal(raw(docEl, '--g-edge-neutral'), '0', 'the second well carries real chroma, so the substrate is chromatic');
  assert.ok(num(docEl, '--g-edge-c2') > 0, 'and the secondary hue is allowed to show');
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · A CHROMATIC SUBSTRATE ⇒ A RELATED LOCAL HUE
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.1 gate — Borealis puts ITS OWN hue on the rim, not a fixed spectrum', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  const cw = await colourway('borealis');
  assert.equal(cw.wells[0].h, 168, 'the fixture still matches the shipped colourway');
  assert.equal(cw.wells[0].c, 0.15, 'and so does its chroma');
  for (const mode of ['light', 'dark']) {
    const docEl = await resolve({ mode, sheet: wellSheet(cw.wells[0], cw.wells[1]) });
    assert.equal(num(docEl, '--g-edge-h'), 168, `${mode}: the primary edge hue IS the first well's hue`);
    assert.equal(num(docEl, '--g-edge-h2'), 205, `${mode}: the secondary is the second well's, and nothing else`);
    assert.ok(num(docEl, '--g-edge-c') > 0, `${mode}: a chromatic substrate produces a chromatic edge`);
    assert.equal(raw(docEl, '--g-edge-neutral'), '0', `${mode}: and reports itself as chromatic`);
  }
});

test('U5.1 — every chromatic colourway lands its own hue, and none of them exceeds the chroma ceiling', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  for (const id of CHROMATIC) {
    const cw = await colourway(id);
    const w1 = cw.wells[0];
    const w2 = cw.wells[1] || cw.wells[0];
    const docEl = await resolve({ mode: 'dark', sheet: wellSheet(w1, w2) });
    assert.equal(num(docEl, '--g-edge-h'), w1.h, `${id}: the rim reports the substrate's own hue`);
    assert.ok(num(docEl, '--g-edge-c') > 0, `${id}: chroma ${w1.c} is over the neutral threshold, so the edge is tinted`);
    // The rim is a HINT of the substrate, never a restatement of it.
    assert.ok(num(docEl, '--g-edge-c') < w1.c, `${id}: the edge chroma is a fraction of the well's, not the well's`);
    assert.ok(num(docEl, '--g-edge-c') <= 0.10, `${id}: and it never passes the .10 ceiling`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · OPACITY BOUNDS ACROSS THE FULL SLIDER SWEEP × BOTH MODES
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.1 — the edge alpha stays inside its hard clamp at every detent, and is exactly zero when off', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  const BAND = { light: [0.06, 0.12], dark: [0.08, 0.16] };
  const cw = await colourway('borealis');
  for (const mode of ['light', 'dark']) {
    const [lo, hi] = BAND[mode];
    for (let i = 0; i <= 20; i++) {
      const level = i / 20;
      const docEl = await resolve({ mode, level, sheet: wellSheet(cw.wells[0], cw.wells[1]) });
      const state = docEl.getAttribute('data-glass');
      const a = num(docEl, '--g-edge-a');
      const b = num(docEl, '--g-bloom-a');
      const w = parseFloat(raw(docEl, '--g-bloom-w'));
      if (state === 'off') {
        assert.equal(a, 0, `${mode}@${level}: matte carries no rim colour at all`);
        assert.equal(b, 0, `${mode}@${level}: and no bloom`);
        assert.equal(num(docEl, '--g-edge-c'), 0, `${mode}@${level}: and no chroma`);
      } else {
        assert.ok(a >= lo && a <= hi, `${mode}@${level}: edge alpha ${a} is inside [${lo}, ${hi}]`);
      }
      // The bloom is never louder than the rim that casts it — at ANY detent,
      // in either state.
      assert.ok(b <= a, `${mode}@${level}: bloom alpha ${b} never exceeds edge alpha ${a}`);
      assert.ok(w >= 2 && w <= 4, `${mode}@${level}: the bloom is ${w}px, inside the ruled 2-4px band`);
      assert.ok(/px$/.test(raw(docEl, '--g-bloom-w')), `${mode}@${level}: and it carries its unit`);
    }
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE TWO ACCESSIBILITY SWITCHES
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.1 gate — Increase Contrast REMOVES the ambient chroma rather than capping it', async () => {
  const cw = await colourway('borealis');
  MQ.transparency = false;
  MQ.contrast = true;
  try {
    for (const mode of ['light', 'dark']) {
      const docEl = await resolve({ mode, sheet: wellSheet(cw.wells[0], cw.wells[1]) });
      // The material itself still exists — Increase Contrast caps --glass at
      // 0.35 rather than killing it. It is the DECORATION that goes away.
      assert.notEqual(docEl.getAttribute('data-glass'), 'off', `${mode}: the material is capped, not killed`);
      assert.equal(num(docEl, '--g-edge-a'), 0, `${mode}: but the rim tint is gone entirely`);
      assert.equal(num(docEl, '--g-bloom-a'), 0, `${mode}: and so is the bloom`);
      assert.equal(num(docEl, '--g-edge-c'), 0, `${mode}: with no residual primary chroma`);
      assert.equal(num(docEl, '--g-edge-c2'), 0, `${mode}: and no residual secondary chroma`);
    }
  } finally {
    MQ.contrast = false;
  }
});

test('U5.1 gate — Reduced Transparency disables displacement, ambient chroma and moving light', async () => {
  const cw = await colourway('borealis');
  MQ.transparency = true;
  MQ.contrast = false;
  try {
    for (const mode of ['light', 'dark']) {
      const docEl = await resolve({ mode, sheet: wellSheet(cw.wells[0], cw.wells[1]) });
      assert.equal(docEl.getAttribute('data-glass'), 'off', `${mode}: the material is off outright`);
      assert.equal(num(docEl, '--g-edge-a'), 0, `${mode}: no ambient chroma on the rim`);
      assert.equal(num(docEl, '--g-bloom-a'), 0, `${mode}: none in the bloom`);
      assert.equal(num(docEl, '--g-edge-c'), 0, `${mode}: and no chroma to draw it with`);
      // 2026-09-24 optimize-16 (C3): --g-energy had no CSS consumer and is no
      // longer written by anyone; the resolver must not reintroduce it.
      assert.equal(raw(docEl, '--g-energy'), '', `${mode}: no moving-light token is written`);
    }
  } finally {
    MQ.transparency = false;
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE SOURCE ASSERTIONS — the rainbow failure mode, statically
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.1 — 96-glass.css reaches no further than the first two wells', async () => {
  const css = readRenderer('styles/96-glass.css');
  assert.ok(!/--bd-h3|--bd-c3|--bd-h4|--bd-c4/.test(css),
    'no third or fourth well is named anywhere in the glass stylesheet');
  // The stylesheet reads RESOLVED tokens only. The wells are backdrop.js's,
  // and glass.js is the one place they are translated.
  assert.ok(!/--bd-h1|--bd-h2|--bd-c1|--bd-c2/.test(css),
    'and the raw wells are not read directly either — only the resolved edge tokens');

  const hues = new Set((css.match(/--g-edge-h\d*/g) || []));
  assert.ok(hues.size <= 2, `at most two edge hue tokens exist; found ${[...hues].join(', ')}`);
  assert.deepEqual([...hues].sort(), ['--g-edge-h', '--g-edge-h2'],
    'and they are exactly the primary and the secondary');
});

test('U5.1 — the rim names no literal hue of its own, and stays inside S4 constraint 12', async () => {
  const css = readRenderer('styles/96-glass.css');
  const js = readRenderer('components/glass.js');
  // Every substrate-hued stop must read a token. A literal hue angle beside a
  // var() chroma would be exactly the "fixed spectrum" the gate forbids.
  const stops = oklchStops(css).filter((s) => /var\(--g-edge-c2?\)/.test(s));
  assert.ok(stops.length >= 4, `the rim, the bloom and the contact shadow all read the edge tokens; found ${stops.length} stops`);
  for (const s of stops) {
    assert.ok(/var\(--g-edge-h2?\)/.test(s), `every substrate-chroma stop takes its hue from a token too: ${s}`);
  }
  // No hue rotation, no per-corner hue, no aberration pass.
  assert.ok(!/hue-rotate/.test(css), 'no hue-rotate anywhere in the glass stylesheet');
  assert.ok(!/hue-rotate/.test(js), 'nor in the engine');
});

test('U5.1 — glass.js reads the wells and never writes them', async () => {
  const js = readRenderer('components/glass.js');
  // A back-import would be a cycle: backdrop.js already imports glass.js.
  assert.ok(!/from\s+['"].*backdrop\.js['"]/.test(js), 'glass.js does not import backdrop.js');
  // The single legal writer of --bd-* is backdrop.js's applySubstrateColor.
  assert.ok(!/setProperty\(\s*['"]--bd-/.test(js), 'and it never writes a --bd- token');
  // ...not even by building the name. U5.6 NARROWED this regex: it used to
  // fail on ANY built '--bd-*' name string, which caught readWells() reading
  // '--bd-c' + i through readVar — a READ, and the very thing the first half
  // of this test says glass.js is allowed to do. The claim is about WRITES, so
  // the assertion is now anchored on setProperty, which is the only way this
  // module could write one.
  assert.ok(!/setProperty\(\s*[^)]*['"]--bd-[a-z]*['"]\s*\+/.test(js),
    'not even by building the name inside a setProperty call');
  // And the reads that DO exist go through readVar, never through a writer.
  const built = js.match(/['"]--bd-[a-z]*['"]\s*\+/g) || [];
  for (const b of built) {
    const at = js.indexOf(b);
    const line = js.slice(js.lastIndexOf('\n', at) + 1, js.indexOf('\n', at));
    assert.match(line, /readVar\(/, `a built --bd- name is read, never written: ${line.trim()}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE FULL CONTRACT, AND ITS SINGLE WRITER
   ═══════════════════════════════════════════════════════════════════════════ */

const CONTRACT = [
  // resolved from the substrate
  '--g-edge-h', '--g-edge-c', '--g-edge-h2', '--g-edge-c2',
  '--g-edge-a', '--g-bloom-a', '--g-bloom-w', '--g-edge-neutral',
  // inert, awaiting U5.3 - U5.6
  // 2026-09-24 optimize-16 (C3): '--g-energy' dropped — no CSS rule reads it.
  '--g-edge-lit-a', '--g-edge-dark-a', '--g-thick-k', '--g-recede',
];

test('U5.1 — applyGlass writes every name in the Wave 5 contract', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  const cw = await colourway('borealis');
  const docEl = await resolve({ mode: 'dark', sheet: wellSheet(cw.wells[0], cw.wells[1]) });
  for (const name of CONTRACT) {
    assert.notEqual(raw(docEl, name), '', `applyGlass writes ${name}`);
  }
});

// U5.6 UPDATED this pin rather than deleting it. When U5.1 landed, all five
// downstream tokens shipped inert so a pre-script frame would be
// indistinguishable from the one before the unit. Two of them have since been
// LIT by the units they were reserved for, and the pin's job changes with
// them: it now records which are live, which are still waiting, and — the part
// that never changes — that every one of them resolves to its identity value
// in the state the product actually boots into.
test('U5.1 (updated by U5.6) — the downstream tokens resolve to their ruled values, and to identity at rest', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  const cw = await colourway('borealis');
  const docEl = await resolve({ mode: 'dark', sheet: wellSheet(cw.wells[0], cw.wells[1]) });

  // LIT by U5.6's handoff item — U5.3 ruled these numbers and 00-base.css has
  // carried them since; the resolver was still writing a placeholder 0 over
  // the top of them, which is the defect U5.6 closed.
  assert.equal(num(docEl, '--g-edge-lit-a'), 0.35, 'U5.3 lit edge: the ruled value');
  assert.equal(num(docEl, '--g-edge-dark-a'), 0.15, 'U5.3 dark edge: the ruled value');

  // STILL INERT — U5.4 writes --g-energy from light-origin.js's own pass, and
  // the resolver's job here is only to publish the identity default.
  // 2026-09-24 optimize-16 (C3): --g-energy is no longer written (no consumer).
  assert.equal(raw(docEl, '--g-energy'), '', 'U5.4 moving light: not written');
  assert.equal(num(docEl, '--g-thick-k'), 1, 'U5.5 thickness scalar: identity, not zero');

  // LIVE but AT REST: a focused window recedes by nothing at all, which is the
  // state every boot starts in.
  assert.equal(num(docEl, '--g-recede'), 0, 'U5.6 recede: zero while the window has focus');
});

test('U5.1 (updated by U5.6) — the two arc alphas still go to ZERO when the decoration is removed', async () => {
  MQ.transparency = true;
  try {
    const cw = await colourway('borealis');
    const docEl = await resolve({ mode: 'dark', sheet: wellSheet(cw.wells[0], cw.wells[1]) });
    assert.equal(docEl.getAttribute('data-glass'), 'off');
    assert.equal(num(docEl, '--g-edge-lit-a'), 0);
    assert.equal(num(docEl, '--g-edge-dark-a'), 0);
  } finally {
    MQ.transparency = false;
  }
});

test('U5.1 — 00-base.css carries the whole contract as inert fallback, and does not redeclare --g-spec-x/y', async () => {
  const css = readRenderer('styles/00-base.css');
  for (const name of CONTRACT) {
    const re = new RegExp(`^\\s*${name.replace(/-/g, '\\-')}\\s*:`, 'm');
    assert.ok(re.test(css), `00-base.css declares ${name}`);
  }
  // U5.4 reads the EXISTING specular pair. Two declarations of one token in
  // one block is how a fallback silently stops being the fallback.
  assert.equal((css.match(/^\s*--g-spec-x\s*:/gm) || []).length, 1, '--g-spec-x is declared exactly once');
  assert.equal((css.match(/^\s*--g-spec-y\s*:/gm) || []).length, 1, '--g-spec-y is declared exactly once');
  // Inert means inert: the pre-script frame must be indistinguishable from the
  // frame before this unit landed.
  assert.ok(/--g-edge-a:\s*0\s*;/.test(css), 'the fallback rim alpha is 0');
  assert.ok(/--g-edge-c:\s*0\s*;/.test(css), 'the fallback rim chroma is 0');
  assert.ok(/--g-bloom-a:\s*0\s*;/.test(css), 'the fallback bloom alpha is 0');
});

test('U5.1 — applyGlass remains the single writer, and the contrast guarantee is untouched', async () => {
  const js = readRenderer('components/glass.js');
  // Every contract token is written from exactly one place.
  for (const name of CONTRACT) {
    const n = (js.match(new RegExp(`setProperty\\(\\s*'${name.replace(/-/g, '\\-')}'`, 'g')) || []).length;
    assert.equal(n, 1, `${name} has exactly one writer`);
  }
  // C-15: the floor and the veil alphas are the closed-form contrast
  // guarantee. This unit paints decoration and must not have touched them.
  assert.ok(/S\.setProperty\('--glass-floor', String\(floor\)\);/.test(js), '--glass-floor is written exactly as before');
  // Re-tuned 2026-09-24 (visual audit) with the overlay lift raised to .56, so
  // every summoned plate still clamps to 100% (s5-overlay-opacity pins that).
  assert.ok(/const floor = dark \? 0\.44 : 0\.58;/.test(js), 'and the per-theme floor values are the ratified ones');
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · IDEMPOTENCE

   The resolver is called on every media change, every theme flip and every
   slider release. Two calls over an unchanged substrate must land byte-
   identical root style, or the engine is accumulating state it does not own.
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.1 — two resolves over an unchanged substrate write identical root style', async () => {
  MQ.transparency = false;
  MQ.contrast = false;
  const cw = await colourway('borealis');
  for (const mode of ['light', 'dark']) {
    const docEl = installDom({ mode, sheet: wellSheet(cw.wells[0], cw.wells[1]) });
    const g = await glassMod();
    g.initGlass({ level: g.GLASS_STANDARD });
    g.applyGlass();
    const first = [...docEl.style.props.entries()].sort().map((e) => e.join(':')).join('\n');
    g.applyGlass();
    const second = [...docEl.style.props.entries()].sort().map((e) => e.join(':')).join('\n');
    assert.equal(second, first, `${mode}: applyGlass is idempotent`);
    // ...and the second call did not ADD a property either.
    assert.equal(docEl.style.props.size, new Set(first.split('\n')).size, `${mode}: no property count drift`);
  }
});
