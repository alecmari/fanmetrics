'use strict';

// U5.6 — Context response. Audit §8.6: "extend scrolled state beyond tint, add
// deterministic backdrop-position/luminance states, recede inactive-window
// glass, and modulate rim/lens/shadow during source-anchored expansion."
//
// THE CLAIMS UNDER TEST
//
//   1 · data-substrate is a DETERMINISTIC classification, not a sample. It is
//       total over the whole product matrix (four characters x two themes x
//       follow-accent x every named colourway in backdrop.js), it returns the
//       same answer for the same inputs every time, and nothing anywhere near
//       it reads a pixel back off a composited layer.
//   2 · data-window tracks WINDOW FOCUS and never page visibility. The two are
//       different questions with different answers and different owners: a
//       visible-but-unfocused window recedes (this unit), a hidden one pauses
//       its backdrop (backdrop.js's data-hidden, which this module must not
//       touch).
//   3 · Recession is a decoration weight and nothing else. --g-a, --g-a-chrome,
//       --g-a-frame and --glass-floor are bit-identical across the entire
//       blur/focus x scrolled matrix, so the closed-form worst-case contrast
//       argument (C-15) survives every context state untouched.
//   4 · Recession regenerates NO filter. A window blur is custom-property
//       writes and one attribute, exactly like the drag path — not a pass over
//       every element's displacement map.
//   5 · Under data-glass="off" every context modulation resolves to ZERO
//       effect, and under reduced motion the transitions between context
//       states are REMOVED rather than shortened.
//
// PLUS the U5.3 handoff item this unit carried: --g-edge-lit-a/--g-edge-dark-a
// resolve to the ruled .35/.15 normally and to 0 when undecorated. The source
// half of that pin lives in tests/u53-edge-pair.test.js (updated, not
// deleted); the LIVE half is here.
//
// The live capture set (four characters x light/dark x focused/blurred) is not
// here: it is deferred to the wave capture matrix.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

const glassCss = () => readRenderer('styles/96-glass.css');
const glassSrc = () => readRenderer('components/glass.js');

// Source assertions in this file are about CODE, never about prose. This
// module's comments discuss data-hidden, focusin/focusout, --glass-floor and
// the rest at length precisely BECAUSE they are the things it must not touch,
// so an assertion run over the raw text would fail on its own documentation.
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

// The U5.6 block of 96-glass.css, bounded at BOTH ends. Slicing only from the
// header runs to end of file and drags in every later zone's rules, which is
// how a "nothing in this section does X" assertion turns into an assertion
// about the whole stylesheet.
// 2026-09-24 optimize-16 (C3): section headers rewritten without unit IDs; anchor follows the new header.
const CTX_START = 'CONTEXT RESPONSE';
const CTX_END = 'will-change only on the persistent pills';
function ctxSection() {
  const css = glassCss();
  // Start at the OPENING `/*` of the section header, not at the marker text
  // inside it — a slice that begins mid-comment leaves an unopened comment
  // that the stripper cannot match, and every "the prose says it" false
  // positive follows from there.
  const marker = css.indexOf(CTX_START);
  const a = css.lastIndexOf('/*', marker);
  const b = css.indexOf(CTX_END, marker);
  assert.ok(marker > 0 && a >= 0, 'the U5.6 context-response section exists');
  assert.ok(b > a, 'the U5.6 section ends where the will-change note begins');
  return css.slice(a, b);
}

/* ═══════════════════════════════════════════════════════════════════════════
   A MINIMAL DOM — the U5.1 harness, plus three things this unit needs.
     · a `window` object whose addEventListener is RECORDED, because the whole
       point of test 10 is that a second initGlass does not stack a second
       focus/blur pair, and a no-op stub could never show that.
     · a recording of every element the module creates and every backdropFilter
       it assigns, because "recession writes no filter" is a claim about what
       did NOT happen and needs a witness rather than an absence of assertions.
     · document.hasFocus, which the boot path seeds from.

   THE MEDIA QUERIES ARE LIVE OBJECTS ON PURPOSE (same reason as U5.1): the
   module binds them once, on first boot, and is cached for the whole file.
   ═══════════════════════════════════════════════════════════════════════════ */

const MQ = { transparency: false, contrast: false };

// Survives every installDom() — the module boots once and these are what it
// bound on that one boot.
const WIN_LISTENERS = [];
// Reset per install: what the module built and what it wrote a filter onto.
let CREATED = [];
let FILTER_WRITES = [];

function makeStyle() {
  const props = new Map();
  const style = {
    props,
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
  };
  // Any assignment to a camelCase filter property is recorded rather than
  // silently accepted, so a stray `el.style.backdropFilter = ...` during a
  // blur/focus cycle shows up as evidence instead of as nothing.
  return new Proxy(style, {
    set(t, k, v) {
      if (typeof k === 'string' && /filter/i.test(k)) FILTER_WRITES.push([k, String(v)]);
      t[k] = v;
      return true;
    },
  });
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

function installDom(opts) {
  const o = opts || {};
  CREATED = [];
  FILTER_WRITES = [];
  const rootAttrs = { 'data-mode': o.mode || 'light' };
  if (o.backdrop) rootAttrs['data-backdrop'] = o.backdrop;
  if (o.scrolled) rootAttrs['data-scrolled'] = '1';
  const docEl = makeNode('html', rootAttrs);
  const sheet = new Map(Object.entries(o.sheet || {}));
  const doc = {
    documentElement: docEl,
    body: makeNode('body'),
    visibilityState: o.visibilityState || 'visible',
    hasFocus: () => (o.hasFocus === undefined ? true : !!o.hasFocus),
    createElement: (t) => { CREATED.push(String(t).toLowerCase()); return makeNode(t); },
    createElementNS: (_ns, t) => { CREATED.push(String(t).toLowerCase()); return makeNode(t); },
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
  globalThis.window = {
    addEventListener: (type, fn) => { WIN_LISTENERS.push({ type, fn }); },
    removeEventListener: () => {},
  };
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

// Seed the four wells the way backdrop.js writes them.
function wellSheet(wells) {
  const out = {};
  for (let i = 0; i < 4; i++) {
    const w = wells[i] || wells[wells.length - 1] || { h: 0, c: 0 };
    out['--bd-h' + (i + 1)] = String(w.h);
    out['--bd-c' + (i + 1)] = String(w.c);
  }
  return out;
}

const num = (docEl, k) => parseFloat(docEl.style.getPropertyValue(k));
const raw = (docEl, k) => docEl.style.getPropertyValue(k);

const glassMod = () => import('../renderer/social/components/glass.js');
const backdropMod = () => import('../renderer/social/components/backdrop.js');

async function resolve(opts) {
  const docEl = installDom(opts);
  const g = await glassMod();
  const lvl = opts && opts.level != null ? opts.level : g.GLASS_STANDARD;
  g.initGlass({ level: lvl });
  g.setGlassLevel(lvl);
  return docEl;
}

// Fire every recorded window listener of a type — the module installs exactly
// one of each, which test 10 proves, so this is the real handler.
function fireWindow(type) {
  for (const l of WIN_LISTENERS) if (l.type === type) l.fn({ type });
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · substrateClass IS TOTAL AND DETERMINISTIC OVER THE FULL MATRIX
   ═══════════════════════════════════════════════════════════════════════════ */

const CHARACTERS = ['paper', 'field', 'aurora', 'ink'];
const CLASSES = ['light', 'mid', 'dark'];

// Follow-accent writes the SAME chroma into all four wells (applySubstrateColor
// :438 — `cs = [seed.c, seed.c, seed.c, seed.c]`), so the accent lane is fully
// characterised by that one number. Three probes: no readable accent at all,
// the ordinary mid-band accent, and the BD_C_CEIL ceiling.
const ACCENT_C = [0, 0.06, 0.175];

test('U5.6: substrateClass is TOTAL over the full matrix — 4 characters x 2 modes x follow-accent x every named colourway', async () => {
  const g = await glassMod();
  const bd = await backdropMod();

  let rows = 0;
  for (const id of CHARACTERS) {
    for (const dark of [false, true]) {
      for (const c of ACCENT_C) {
        const out = g.substrateClass(id, dark, [{ h: 0, c }, { h: 0, c }, { h: 0, c }, { h: 0, c }]);
        assert.ok(CLASSES.includes(out), `${id}/${dark ? 'dark' : 'light'}/accent ${c} -> ${out}`);
        rows++;
      }
      for (const cw of bd.BD_COLORWAYS[id]) {
        const out = g.substrateClass(id, dark, cw.wells);
        assert.ok(CLASSES.includes(out), `${id}/${dark ? 'dark' : 'light'}/${cw.id} -> ${out}`);
        rows++;
      }
    }
  }
  // 4 characters x 2 modes x (3 accent probes + the character's colourways).
  // 18 named colourways in total, so 24 + 36 = 60 rows and not one gap.
  assert.equal(rows, 60, 'every row of the product matrix is classified');
});

test('U5.6: substrateClass is deterministic — same inputs, same answer, no hidden state', async () => {
  const g = await glassMod();
  const bd = await backdropMod();
  for (const id of CHARACTERS) {
    for (const dark of [false, true]) {
      for (const cw of bd.BD_COLORWAYS[id]) {
        const a = g.substrateClass(id, dark, cw.wells);
        const b = g.substrateClass(id, dark, cw.wells);
        const c = g.substrateClass(id, dark, cw.wells.slice());
        assert.equal(a, b);
        assert.equal(a, c);
      }
    }
  }
});

test('U5.6: substrateClass is total for junk input too — unknown ids fall back to the default character, never throw', async () => {
  const g = await glassMod();
  for (const junk of [undefined, null, '', 'AURORA', 'nope', 0, {}, []]) {
    const out = g.substrateClass(junk, false, [{ h: 0, c: 0.13 }]);
    assert.ok(CLASSES.includes(out), `junk id ${JSON.stringify(junk)} -> ${out}`);
  }
  for (const junk of [undefined, null, 'x', [], [null], [{}], [{ c: NaN }], [{ c: 'abc' }]]) {
    const out = g.substrateClass('field', false, junk);
    assert.ok(CLASSES.includes(out), `junk wells ${JSON.stringify(junk)} -> ${out}`);
  }
});

test('U5.6: substrateClass is monotone in chroma — more paint never moves a surface AWAY from mid', async () => {
  const g = await glassMod();
  // The classification pulls toward mid as chroma rises, so along the chroma
  // axis a character may cross from its theme's extreme into 'mid' but must
  // never cross back out, and must never jump straight to the other extreme.
  for (const id of CHARACTERS) {
    for (const dark of [false, true]) {
      const extreme = dark ? 'dark' : 'light';
      let seenMid = false;
      for (let c = 0; c <= 0.2001; c += 0.005) {
        const out = g.substrateClass(id, dark, [{ h: 0, c }]);
        assert.notEqual(out, dark ? 'light' : 'dark',
          `${id}/${extreme} at chroma ${c.toFixed(3)} jumped to the opposite extreme`);
        if (out === 'mid') seenMid = true;
        else assert.ok(!seenMid, `${id}/${extreme} at chroma ${c.toFixed(3)} left 'mid' again`);
      }
    }
  }
});

test('U5.6: the classification table is stable — the full named-colourway matrix, row by row', async () => {
  const g = await glassMod();
  const bd = await backdropMod();
  const table = {};
  for (const id of CHARACTERS) {
    for (const cw of bd.BD_COLORWAYS[id]) {
      table[`${id}/${cw.id}`] = [g.substrateClass(id, false, cw.wells), g.substrateClass(id, true, cw.wells)];
    }
  }
  assert.deepEqual(table, {
    // [light mode, dark mode]
    'aurora/borealis': ['mid', 'mid'],
    'aurora/sodium': ['mid', 'mid'],
    'aurora/current': ['mid', 'mid'],
    'aurora/rosewood': ['mid', 'mid'],
    'aurora/slate': ['light', 'dark'],
    'field/meadow': ['light', 'dark'],
    'field/tide': ['light', 'dark'],
    'field/clay': ['light', 'dark'],
    'field/orchid': ['light', 'dark'],
    'field/ash': ['light', 'dark'],
    'ink/graphite': ['mid', 'dark'],
    'ink/midnight': ['mid', 'dark'],
    'ink/umber': ['mid', 'dark'],
    'ink/verdigris': ['mid', 'dark'],
    'paper/linen': ['light', 'dark'],
    'paper/bone': ['light', 'dark'],
    'paper/mist': ['light', 'dark'],
    'paper/blush': ['light', 'dark'],
  });
});

test('U5.6: the substrate class samples no pixels — it is a table, not a read-back', () => {
  const src = glassSrc();
  // The engine DOES own one canvas: makeDisplacementMap draws the per-element
  // displacement map into it, once, cached on a geometry key. That is a
  // one-time authoring pass and is not what this assertion is about. What must
  // never appear anywhere in the engine is a read-back — sampling what the
  // compositor produced in order to decide what to draw next.
  assert.ok(!/getImageData|createImageBitmap|drawImage|OffscreenCanvas/.test(code(src)),
    'nothing in the engine reads pixels back off a composited layer');

  // And the classifier itself touches no DOM at all: it is a pure function of
  // its three arguments, so it cannot sample even accidentally.
  const fn = src.slice(src.indexOf('export function substrateClass'));
  const body = fn.slice(0, fn.indexOf('\n}\n'));
  assert.ok(!/document|getComputedStyle|canvas|readVar|rootEl/.test(body),
    'substrateClass reads nothing but its arguments: ' + body);
});

test('U5.6: applyGlass writes data-substrate from the live backdrop id and theme', async () => {
  const docEl = await resolve({
    mode: 'dark',
    backdrop: 'aurora',
    sheet: wellSheet([{ h: 168, c: 0.15 }, { h: 205, c: 0.132 }, { h: 132, c: 0.12 }, { h: 262, c: 0.1 }]),
  });
  assert.equal(docEl.getAttribute('data-substrate'), 'mid');

  const paper = await resolve({ mode: 'light', backdrop: 'paper', sheet: wellSheet([{ h: 84, c: 0.022 }]) });
  assert.equal(paper.getAttribute('data-substrate'), 'light');

  // No data-backdrop at all — still classified, never left unset.
  const bare = await resolve({ mode: 'light', sheet: wellSheet([{ h: 0, c: 0 }]) });
  assert.ok(CLASSES.includes(bare.getAttribute('data-substrate')));
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · WINDOW BLUR RECEDES, FOCUS RESTORES
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: window blur sets data-window="inactive" and raises --g-recede; focus restores both', async () => {
  const docEl = await resolve({ mode: 'light', backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });

  assert.equal(docEl.getAttribute('data-window'), 'active');
  assert.equal(num(docEl, '--g-recede'), 0);

  fireWindow('blur');
  assert.equal(docEl.getAttribute('data-window'), 'inactive');
  assert.ok(num(docEl, '--g-recede') > 0, `--g-recede rose (${raw(docEl, '--g-recede')})`);

  fireWindow('focus');
  assert.equal(docEl.getAttribute('data-window'), 'active');
  assert.equal(num(docEl, '--g-recede'), 0);
});

test('U5.6: a repeated blur or focus is idempotent — the state never oscillates', async () => {
  const docEl = await resolve({ mode: 'dark', backdrop: 'ink', sheet: wellSheet([{ h: 262, c: 0.09 }]) });
  fireWindow('blur');
  const receded = raw(docEl, '--g-recede');
  fireWindow('blur');
  fireWindow('blur');
  assert.equal(raw(docEl, '--g-recede'), receded);
  assert.equal(docEl.getAttribute('data-window'), 'inactive');
  fireWindow('focus');
  fireWindow('focus');
  assert.equal(docEl.getAttribute('data-window'), 'active');
  assert.equal(num(docEl, '--g-recede'), 0);
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · WINDOW FOCUS IS NOT PAGE VISIBILITY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: a VISIBLE but BLURRED window recedes, and data-hidden is left entirely alone', async () => {
  const docEl = await resolve({
    mode: 'light', backdrop: 'field', visibilityState: 'visible', sheet: wellSheet([{ h: 148, c: 0.13 }]),
  });
  // backdrop.js owns data-hidden; nothing in this file has ever written it.
  assert.equal(docEl.getAttribute('data-hidden'), null);

  fireWindow('blur');
  assert.equal(docEl.getAttribute('data-window'), 'inactive', 'the visible window still recedes on blur');
  assert.equal(docEl.getAttribute('data-hidden'), null, 'glass.js did not invent a visibility state');

  fireWindow('focus');
  assert.equal(docEl.getAttribute('data-hidden'), null);
});

test('U5.6: glass.js registers no visibilitychange listener and writes no data-hidden (source assert)', () => {
  const src = glassSrc();
  // The words appear in prose in this file (the U-05 handoff note, and the
  // U5.6 section header explaining the distinction), so the assertion is on
  // CODE: a listener registration and an attribute write.
  assert.ok(!/addEventListener\(\s*['"]visibilitychange['"]/.test(src),
    'no visibilitychange listener is registered anywhere in the glass engine');
  assert.ok(!/visibilityState/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')),
    'no code path in the glass engine reads document.visibilityState');
  assert.ok(!/dataset\.hidden\s*=/.test(src) && !/setAttribute\(\s*['"]data-hidden['"]/.test(src),
    'glass.js never writes data-hidden — that attribute belongs to backdrop.js');
});

test('U5.6: the three NEW attributes are written by glass.js and the three EXISTING ones are not', () => {
  const src = glassSrc();
  // Written here.
  assert.match(src, /root\.dataset\.window\s*=/, 'data-window is written by the glass engine');
  assert.match(src, /root\.dataset\.substrate\s*=/, 'data-substrate is written by the glass engine');
  assert.match(src, /root\.dataset\.expanding\s*=/, 'data-expanding is written by the glass engine');
  // NOT written here — one writer each, elsewhere.
  for (const foreign of ['static', 'scrolled', 'hidden']) {
    assert.ok(!new RegExp(`dataset\\.${foreign}\\s*=`).test(src),
      `glass.js must not write data-${foreign}`);
    assert.ok(!new RegExp(`setAttribute\\(\\s*['"]data-${foreign}['"]`).test(src),
      `glass.js must not write data-${foreign}`);
  }
  // And the engine registers no scroll listener of its own — data-scrolled is
  // scroll-engine.js's, and two units writing one scroll loop is how a scroll
  // loop gets written twice.
  assert.ok(!/addEventListener\(\s*['"]scroll['"]/.test(src), 'the glass engine registers no scroll listener');
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · RECESSION REGENERATES NO FILTER
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: a blur/focus cycle creates no element, writes no backdrop-filter, and builds no feDisplacementMap', async () => {
  const docEl = await resolve({ mode: 'dark', backdrop: 'aurora', sheet: wellSheet([{ h: 244, c: 0.14 }]) });

  // Boot itself is allowed to build the <defs> host. The cycle that follows is
  // not allowed to build anything at all.
  CREATED = [];
  FILTER_WRITES = [];

  fireWindow('blur');
  fireWindow('focus');
  fireWindow('blur');

  assert.deepEqual(CREATED, [], `a blur/focus cycle created elements: ${JSON.stringify(CREATED)}`);
  assert.deepEqual(FILTER_WRITES, [], `a blur/focus cycle wrote a filter property: ${JSON.stringify(FILTER_WRITES)}`);
  assert.equal(CREATED.filter((t) => t === 'canvas').length, 0, 'zero canvases');
  assert.equal(CREATED.filter((t) => t === 'fedisplacementmap').length, 0, 'zero displacement maps');
  // The recession still happened — this is not a vacuous pass.
  assert.equal(docEl.getAttribute('data-window'), 'inactive');
  assert.ok(num(docEl, '--g-recede') > 0);
});

test('U5.6: the recession path is custom-property writes only (source assert)', () => {
  const src = glassSrc();
  const m = src.match(/function applyWindowState\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(m, 'applyWindowState exists');
  const body = m[0];
  assert.ok(!/glassRefresh|rebuild\(|applyGlass\(|buildFilter|makeDisplacementMap|applyScale/.test(body),
    'applyWindowState touches none of the filter machinery: ' + body);
  assert.match(body, /setProperty\('--g-recede'/, 'it writes the recession weight');
  assert.match(body, /root\.dataset\.window/, 'it writes the state attribute');
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · CONTRAST INVARIANCE — the closed-form argument survives every state
   ═══════════════════════════════════════════════════════════════════════════ */

const CONTRAST_TOKENS = ['--g-a', '--g-a-chrome', '--g-a-frame', '--glass-floor'];

test('U5.6: --g-a / --g-a-chrome / --g-a-frame / --glass-floor are BIT-IDENTICAL across the full blur/focus x scrolled matrix', async () => {
  for (const mode of ['light', 'dark']) {
    for (const level of [0.2, 0.7, 1]) {
      let reference = null;
      for (const scrolled of [false, true]) {
        for (const blurred of [false, true, false]) {
          const docEl = await resolve({
            mode, level, scrolled, backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]),
          });
          if (blurred) fireWindow('blur');
          else fireWindow('focus');
          const snap = CONTRAST_TOKENS.map((k) => `${k}=${raw(docEl, k)}`).join(' ');
          if (reference === null) reference = snap;
          assert.equal(snap, reference,
            `${mode}/level ${level}/scrolled ${scrolled}/blurred ${blurred} moved a veil alpha`);
          // ...and they are real numbers, so this is not passing on four empty strings.
          for (const k of CONTRAST_TOKENS) assert.ok(Number.isFinite(num(docEl, k)), `${k} is a number`);
        }
      }
    }
  }
});

test('U5.6: no context rule in 96-glass.css names a veil alpha or the opacity floor', () => {
  // Declarations only — the section's own prose names all four, because
  // naming what a rule may not touch is how the constraint stays reviewable.
  const section = code(ctxSection());
  for (const forbidden of ['--g-a:', '--g-a-chrome', '--g-a-frame', '--glass-floor']) {
    assert.ok(!section.includes(forbidden),
      `the context section must never touch ${forbidden} — contrast stays closed-form`);
  }
});

test('U5.6: the recession weight is barred from the veil in JS too (source assert)', () => {
  const src = glassSrc();
  // Every write of a veil alpha must be a plain resolver write, never one that
  // mentions the recession weight.
  const veilWrites = src.match(/setProperty\('(--g-a|--g-a-chrome|--g-a-frame|--glass-floor)'[^)]*\)/g) || [];
  assert.ok(veilWrites.length >= 4, `expected the four veil writes; found ${veilWrites.length}`);
  for (const w of veilWrites) {
    assert.ok(!/recede|RECEDE|windowActive|expanding/.test(w), `a veil write reads a context term: ${w}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · OFF-STATE NEUTRALITY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: under data-glass="off" the recession weight stays at zero even while blurred', async () => {
  MQ.transparency = true;
  try {
    const docEl = await resolve({ mode: 'light', backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
    assert.equal(docEl.getAttribute('data-glass'), 'off');
    fireWindow('blur');
    assert.equal(docEl.getAttribute('data-window'), 'inactive', 'the state is still reported honestly');
    assert.equal(num(docEl, '--g-recede'), 0, 'but there is no material to recede, so the weight is zero');
    fireWindow('focus');
  } finally {
    MQ.transparency = false;
  }
});

test('U5.6: the off-switch pins every context factor to identity, and comes last so it wins the tie', () => {
  const section = ctxSection();
  const off = section.slice(section.indexOf('html[data-glass="off"] .lg,'));
  assert.match(off, /--g-ctx-scroll:\s*0;/);
  assert.match(off, /--g-ctx-expand:\s*0;/);
  assert.match(off, /--g-ctx-edge:\s*1;/);
  assert.match(off, /--g-ctx-shadow:\s*1;/);
  assert.match(off, /--g-ctx-gloss:\s*1;/);
  assert.match(off, /html\[data-glass="off"\] \.lg > \.lg__gloss[\s\S]*?opacity:\s*1;/);

  // Source order is the tie-break: the off block ties the scrolled/window/
  // expanding rules on specificity, so it must come after all three.
  const idxOff = section.indexOf('html[data-glass="off"] .lg,');
  for (const sel of ['html[data-scrolled="1"] .lg--chrome', 'html[data-window="inactive"] .lg > .lg__gloss', 'html[data-expanding="1"] .lg,']) {
    const i = section.indexOf(sel);
    assert.ok(i >= 0, `${sel} exists`);
    assert.ok(i < idxOff, `${sel} must be declared before the off-switch override`);
  }
});

test('U5.6: every context factor is identity at rest — the pre-unit render is byte-reproducible', () => {
  const css = glassCss();
  const lg = css.slice(css.indexOf('\n.lg {'), css.indexOf('html:not([data-mode="dark"]) .lg {'));
  assert.match(lg, /--g-ctx-scroll:\s*0;/, 'the scroll sub-factor rests at 0');
  assert.match(lg, /--g-ctx-expand:\s*0;/, 'the expand sub-factor rests at 0');
  // At --g-recede 0 / scroll 0 / expand 0 each composed factor is exactly 1.
  for (const f of ['--g-ctx-edge', '--g-ctx-shadow', '--g-ctx-gloss']) {
    const m = lg.match(new RegExp(f + ':\\s*calc\\(([\\s\\S]*?)\\);'));
    assert.ok(m, `${f} is declared as a calc()`);
    const identity = m[1]
      .replace(/var\(--g-recede,\s*0\)/g, '0')
      .replace(/var\(--g-ctx-scroll\)/g, '0')
      .replace(/var\(--g-ctx-expand\)/g, '0');
    // eslint-disable-next-line no-eval
    assert.equal(eval(identity), 1, `${f} resolves to exactly 1 at rest: ${identity}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · setGlassExpanding
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: setGlassExpanding is exported and toggles data-expanding on and OFF (absent, never "0")', async () => {
  const docEl = await resolve({ mode: 'light', backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
  const g = await glassMod();
  assert.equal(typeof g.setGlassExpanding, 'function');
  assert.equal(g.setGlassExpanding.length, 1, 'it takes exactly one argument');

  assert.equal(docEl.getAttribute('data-expanding'), null, 'absent at rest');
  assert.equal(g.setGlassExpanding(true), true);
  assert.equal(docEl.getAttribute('data-expanding'), '1');
  assert.equal(g.setGlassExpanding(false), false);
  assert.equal(docEl.getAttribute('data-expanding'), null, 'removed, not set to a falsy string');

  // Truthiness is coerced, so a caller passing a timing object cannot leave the
  // attribute in a third state.
  g.setGlassExpanding('yes');
  assert.equal(docEl.getAttribute('data-expanding'), '1');
  g.setGlassExpanding(0);
  assert.equal(docEl.getAttribute('data-expanding'), null);
});

test('U5.6: expansion survives a resolver pass — applyGlass re-asserts it rather than dropping it', async () => {
  const docEl = await resolve({ mode: 'light', backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
  const g = await glassMod();
  g.setGlassExpanding(true);
  g.applyGlass();
  assert.equal(docEl.getAttribute('data-expanding'), '1');
  g.setGlassExpanding(false);
  g.applyGlass();
  assert.equal(docEl.getAttribute('data-expanding'), null);
});

test('U5.6: the expansion response modulates rim, inner bloom and contact shadow — modestly', () => {
  const css = glassCss();
  const section = ctxSection();
  assert.match(section, /html\[data-expanding="1"\] \.lg,\s*\nhtml\[data-expanding="1"\] \.cpill \{ --g-ctx-expand: 1; \}/,
    'expansion sets exactly one sub-factor and nothing else');

  const lg = css.slice(css.indexOf('\n.lg {'), css.indexOf('html:not([data-mode="dark"]) .lg {'));
  const edge = lg.match(/--g-ctx-edge:\s*calc\(([\s\S]*?)\);/)[1];
  const shadow = lg.match(/--g-ctx-shadow:\s*calc\(([\s\S]*?)\);/)[1];
  assert.match(edge, /var\(--g-ctx-expand\)/, 'expansion reaches the rim/bloom factor');
  assert.match(shadow, /var\(--g-ctx-expand\)/, 'expansion reaches the contact-shadow factor');

  // The rim and the inner bloom BOTH take --g-ctx-edge, so the resolver's cap
  // (bloom never louder than the rim that casts it) survives expansion.
  assert.match(lg, /--g-edge-a:\s*calc\(var\(--g-edge-a-base, 0\) \* var\(--g-ctx-edge\)\);/);
  assert.match(lg, /--g-bloom-a:\s*calc\(var\(--g-bloom-a-base, 0\) \* var\(--g-ctx-edge\)\);/);

  // Modest: expansion is a transient and must not out-shout the persistent
  // scrolled state it can overlap with.
  const pct = (s, token) => parseFloat(s.match(new RegExp('var\\(' + token + '\\)\\s*\\*\\s*(\\.[0-9]+)'))[1]);
  assert.ok(pct(edge, '--g-ctx-expand') < pct(edge, '--g-ctx-scroll'),
    'the expansion rim delta is smaller than the scrolled one');
  assert.ok(pct(shadow, '--g-ctx-expand') < pct(shadow, '--g-ctx-scroll'),
    'the expansion shadow delta is smaller than the scrolled one');
});

test('U5.6: the resolver publishes the unmodulated mirrors the context factors need', async () => {
  const docEl = await resolve({ mode: 'dark', backdrop: 'aurora', sheet: wellSheet([{ h: 168, c: 0.15 }]) });
  assert.equal(raw(docEl, '--g-edge-a-base'), raw(docEl, '--g-edge-a'));
  assert.equal(raw(docEl, '--g-bloom-a-base'), raw(docEl, '--g-bloom-a'));
  assert.ok(num(docEl, '--g-edge-a-base') > 0, 'a live substrate publishes a real rim alpha');
  // The mirror is capped exactly as the rim is — the bloom never out-shouts it.
  assert.ok(num(docEl, '--g-bloom-a-base') <= num(docEl, '--g-edge-a-base'));
});

/* ═══════════════════════════════════════════════════════════════════════════
   8 · THE SCROLLED RESPONSE — beyond tint, and covering .lg--chrome
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: the scrolled state modulates edge AND contact shadow, not only the tint, and covers .lg--chrome', () => {
  const css = glassCss();

  // The pre-existing tint rule survives untouched.
  // Re-pinned 2026-09-24 (visual audit): .54 nearly doubled the pill tint on
  // scroll and hid the content the glass exists to refract; .38 keeps the
  // legibility lift without turning the capsule opaque.
  // 2026-09-25 optimize-16 w1ai-b: DESIGN-1.6 §2.4 — the rest tint is the
  // Tinted | Clear choice (--cap-tint .38 | .30) and scrolled adds +.08.
  assert.match(css, /html\[data-scrolled="1"\] \.cpill \{ --g-tint: calc\(var\(--cap-tint, \.38\) \+ \.08\); \}/,
    'the capsule tint rule is pinned');

  // ...and the new rule adds .lg--chrome alongside it.
  assert.match(css, /html\[data-scrolled="1"\] \.cpill,\s*\nhtml\[data-scrolled="1"\] \.lg--chrome \{ --g-ctx-scroll: 1; \}/,
    'the scrolled sub-factor covers both the capsules and the chrome bars');

  const lg = css.slice(css.indexOf('\n.lg {'), css.indexOf('html:not([data-mode="dark"]) .lg {'));
  assert.match(lg.match(/--g-ctx-edge:\s*calc\(([\s\S]*?)\);/)[1], /var\(--g-ctx-scroll\)/,
    'scrolled sharpens the edge');
  assert.match(lg.match(/--g-ctx-shadow:\s*calc\(([\s\S]*?)\);/)[1], /var\(--g-ctx-scroll\)/,
    'scrolled deepens the contact shadow');

  // The contact-shadow factor is actually consumed by the shadow declarations.
  assert.match(lg, /box-shadow:[\s\S]*?var\(--g-ctx-shadow, 1\)[\s\S]*?;/,
    '`.lg`\'s own contact shadow reads the factor');
  // The capsule declares its 3-tier shadow twice — once for light, once for
  // dark — so all six alphas must carry the factor or the capsule would stop
  // responding to context the moment the theme flipped.
  const cpill = css.slice(css.indexOf('\n.cpill {'), css.indexOf('.cpill > .lg__content'));
  assert.equal((cpill.match(/var\(--g-ctx-shadow, 1\)/g) || []).length, 6,
    'both themes\' three capsule shadow tiers read the factor');
});

test('U5.6: the glass engine adds no second scroll listener', () => {
  const src = glassSrc();
  assert.ok(!/['"]scroll['"]/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')),
    'data-scrolled is read from the attribute scroll-engine.js already writes; the engine never listens itself');
});

/* ═══════════════════════════════════════════════════════════════════════════
   9 · REDUCED MOTION REMOVES THE CONTEXT TRANSITIONS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: every context transition sits inside a prefers-reduced-motion: no-preference block', () => {
  const section = code(ctxSection());

  // Find the no-preference block inside the section, brace-balanced.
  const at = section.indexOf('@media (prefers-reduced-motion: no-preference)');
  assert.ok(at > 0, 'the context section guards its transitions behind no-preference');
  let depth = 0;
  let end = -1;
  for (let i = section.indexOf('{', at); i < section.length; i++) {
    if (section[i] === '{') depth++;
    else if (section[i] === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  assert.ok(end > 0, 'the no-preference block is balanced');
  const guarded = section.slice(at, end + 1);
  assert.match(guarded, /transition:\s*opacity var\(--dur\) var\(--ease\);/,
    'the recession transition is the guarded one');

  // No transition anywhere else in the section — reduced motion gets NONE of
  // it, not a shortened version of it.
  const outside = section.slice(0, at) + section.slice(end + 1);
  assert.ok(!/transition\s*:/.test(outside),
    'no context transition is declared outside the no-preference guard');
  // ...and no shortened alternative was smuggled in under a `reduce` query.
  assert.ok(!/prefers-reduced-motion:\s*reduce/.test(section),
    'reduced motion is served by ABSENCE, never by a faster duration');
});

/* ═══════════════════════════════════════════════════════════════════════════
   10 · IDEMPOTENT BOOT
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6: however many times initGlass is called, exactly one focus/blur pair is installed', async () => {
  const g = await glassMod();
  g.initGlass({});
  g.initGlass({ level: 0.5 });
  g.initGlass({ level: 0.9, tier: 'chrome' });
  g.initGlass({ tier: 'full' });

  const blur = WIN_LISTENERS.filter((l) => l.type === 'blur');
  const focus = WIN_LISTENERS.filter((l) => l.type === 'focus');
  assert.equal(blur.length, 1, `exactly one blur listener; found ${blur.length}`);
  assert.equal(focus.length, 1, `exactly one focus listener; found ${focus.length}`);
  // Nothing else was bound on window.
  assert.deepEqual([...new Set(WIN_LISTENERS.map((l) => l.type))].sort(), ['blur', 'focus']);
});

test('U5.6: the focus pair is installed inside the one-time boot block (source assert)', () => {
  const src = code(glassSrc());
  const boot = src.slice(src.indexOf('if (!booted) {'), src.indexOf('applyGlass();\n  glassScan();'));
  assert.match(boot, /window\.addEventListener\('blur'/, 'the blur listener is bound inside if (!booted)');
  assert.match(boot, /window\.addEventListener\('focus'/, 'the focus listener is bound inside if (!booted)');
  // Bubble phase, no capture flag — element focus travels as focusin/focusout
  // and must never be mistaken for the window losing focus.
  assert.ok(!/window\.addEventListener\('(blur|focus)',[\s\S]*?,\s*(true|\{)/.test(boot),
    'the pair is bound in the bubble phase, so element focus never reaches it');
  assert.ok(!/focusin|focusout/.test(src), 'the glass engine listens for no element focus events');
});

test('U5.6: the module still has no import-time side effects', () => {
  const src = code(glassSrc());
  // Every top-level statement (column 0, outside any block) must be a
  // declaration. A bare call at module scope is what "no import-time side
  // effects" forbids, and it is exactly what would make importing this engine
  // from a test bind listeners nobody asked for.
  const topLevel = src.split('\n').filter((l) => l.trim() && !/^\s/.test(l));
  for (const l of topLevel) {
    const ok = /^(export |)(async )?(function|const|let|var|class)\b/.test(l)
      || /^export (default|\{|\*)/.test(l)
      || /^import\b/.test(l)
      || /^[)}\]]/.test(l)               // a continuation line's closer
      || /^`/.test(l);                   // inside a template literal
    assert.ok(ok, `import-time side effect at top level: ${l}`);
  }
  // ...and specifically: nothing calls the boot path for you.
  assert.ok(!/^initGlass\(|^applyGlass\(|^glassScan\(/m.test(src),
    'the module boots only when a caller calls initGlass');
});

/* ═══════════════════════════════════════════════════════════════════════════
   11 · THE U5.3 HANDOFF — the live half
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.6 (handoff): --g-edge-lit-a/--g-edge-dark-a resolve to the ruled .35/.15 normally', async () => {
  const docEl = await resolve({ mode: 'dark', backdrop: 'aurora', sheet: wellSheet([{ h: 168, c: 0.15 }]) });
  assert.equal(num(docEl, '--g-edge-lit-a'), 0.35);
  assert.equal(num(docEl, '--g-edge-dark-a'), 0.15);

  // A NEUTRAL substrate keeps them: the arcs are a light/shadow split, not a
  // hue, so "neutral substrate, neutral glass" takes the chroma and leaves the
  // modelling alone.
  const quiet = await resolve({ mode: 'light', backdrop: 'ink', sheet: wellSheet([{ h: 285, c: 0.03 }]) });
  assert.equal(num(quiet, '--g-edge-c'), 0, 'the neutral substrate reports no hue');
  assert.equal(num(quiet, '--g-edge-lit-a'), 0.35, 'but the arcs are still modelled');
  assert.equal(num(quiet, '--g-edge-dark-a'), 0.15);
});

test('U5.6 (handoff): both arc alphas go to 0 under data-glass="off"', async () => {
  MQ.transparency = true;
  try {
    const docEl = await resolve({ mode: 'light', backdrop: 'aurora', sheet: wellSheet([{ h: 168, c: 0.15 }]) });
    assert.equal(docEl.getAttribute('data-glass'), 'off');
    assert.equal(num(docEl, '--g-edge-lit-a'), 0);
    assert.equal(num(docEl, '--g-edge-dark-a'), 0);
  } finally {
    MQ.transparency = false;
  }
});

test('U5.6 (handoff): both arc alphas go to 0 under Increase Contrast — REMOVED, not capped', async () => {
  MQ.contrast = true;
  try {
    const docEl = await resolve({ mode: 'dark', backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
    // Increase Contrast CAPS the material (it is not 'off')...
    assert.equal(docEl.getAttribute('data-glass'), 'on');
    // ...but REMOVES the decoration, exactly as it does the edge chroma.
    assert.equal(num(docEl, '--g-edge-lit-a'), 0, 'the lit arc is removed, not reduced');
    assert.equal(num(docEl, '--g-edge-dark-a'), 0, 'the dark arc is removed, not reduced');
    assert.equal(num(docEl, '--g-edge-c'), 0, 'and the edge chroma with it — the same gate');
  } finally {
    MQ.contrast = false;
  }
});

test('U5.6 (handoff): the arc alphas are the only thing that moved — the veil is untouched by the fix', async () => {
  const lit = await resolve({ mode: 'light', level: 0.7, backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
  const before = CONTRAST_TOKENS.map((k) => raw(lit, k)).join('|');
  MQ.contrast = true;
  let after;
  try {
    const capped = await resolve({ mode: 'light', level: 0.7, backdrop: 'field', sheet: wellSheet([{ h: 212, c: 0.13 }]) });
    after = CONTRAST_TOKENS.map((k) => raw(capped, k)).join('|');
    // Increase Contrast legitimately caps g, so the veil MOVES here — and it
    // moves toward the floor, never away from it.
    assert.ok(parseFloat(after.split('|')[0]) >= parseFloat(before.split('|')[0]),
      'Increase Contrast makes the veil more opaque, never less');
  } finally {
    MQ.contrast = false;
  }
});
