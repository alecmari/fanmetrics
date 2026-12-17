'use strict';

// U5.2 — Optical witnesses.
//
// audit §8 improvement 2: "add one or two broad irregular caustic pools/arcs
// beneath top chrome. They must be invisible as standalone lines and become
// apparent only when bent/concentrated by glass." The audit names the smooth
// pastel field itself as the PRIMARY root cause of the flat glass read — a
// lens's displacement map only has something to shear where the surface
// underneath has a local luminance edge, and an unbroken wash has none.
//
// This unit adds exactly one new field layer (`caustics`, two `.caustic`
// children) mounted between .blobs and .mesh, with all appearance in
// 97-backdrop.css and colour drawn only from the --bd-h/--bd-c wells. These
// tests pin: layer order + child count in the live DOM, well-only colour,
// no forbidden animated properties, motion-gating (vacuous here — the layer
// carries no animation at all), and that backdrop.js's MUST-NEVER list
// (--floor-a / --glass-floor / a read-model import) still holds.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

// ── A minimal DOM, just enough for mountField() ─────────────────────────────
// backdrop.js's mountField only ever creates elements, sets classNames,
// appends children, and inserts the field as document.body's first child. It
// never queries styles or attributes on these nodes, so the stub is thin.

function makeNode(tag) {
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    attrs: {},
    children: [],
    parentNode: null,
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    insertBefore(c, ref) {
      const i = ref ? this.children.indexOf(ref) : -1;
      if (i < 0) this.children.push(c); else this.children.splice(i, 0, c);
      c.parentNode = this;
      return c;
    },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    get id() { return this.attrs.id || ''; },
    set id(v) { this.attrs.id = v; },
    style: { setProperty() {}, getPropertyValue: () => '' },
  };
  return node;
}

function installDom() {
  const docEl = makeNode('html');
  const body = makeNode('body');
  body.firstChild = null;
  const nodesById = new Map();
  const doc = {
    documentElement: docEl,
    body,
    createElement: (t) => makeNode(t),
    getElementById(id) {
      // walk the tree lazily: only #field is ever looked up in this module.
      const stack = [body];
      while (stack.length) {
        const n = stack.pop();
        if (n.id === id) return n;
        stack.push(...n.children);
      }
      return null;
    },
    addEventListener() {},
    removeEventListener() {},
    visibilityState: 'visible',
  };
  Object.defineProperty(body, 'firstChild', {
    get() { return body.children[0] || null; },
  });
  globalThis.document = doc;
  globalThis.window = globalThis.window || {};
  globalThis.matchMedia = () => null;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  return doc;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 & 2 — layer order, child count, aria-hidden
// ═══════════════════════════════════════════════════════════════════════════

test('U5.2: mountField places exactly one caustics layer, after blobs and before mesh, with 2 children', async () => {
  installDom();
  const bd = await import('../renderer/social/components/backdrop.js');
  const field = bd.mountField();
  assert.ok(field, 'the field mounts');
  assert.equal(field.getAttribute('aria-hidden'), 'true', '#field keeps aria-hidden');

  const classes = field.children.map((c) => c.className);
  const causticsHits = classes.filter((c) => c === 'layer caustics');
  assert.equal(causticsHits.length, 1, `exactly one caustics layer; got classes: ${classes.join(', ')}`);

  const blobsIdx = classes.indexOf('layer blobs');
  const causticsIdx = classes.indexOf('layer caustics');
  const meshIdx = classes.indexOf('layer mesh mesh-static');
  assert.ok(blobsIdx >= 0 && meshIdx >= 0, 'blobs and mesh mesh-static layers are still present');
  assert.ok(
    blobsIdx < causticsIdx && causticsIdx < meshIdx,
    `caustics must sit after blobs and before mesh; got order ${classes.join(', ')}`,
  );

  const causticsLayer = field.children[causticsIdx];
  assert.equal(causticsLayer.children.length, 2, 'the caustics layer has exactly 2 children');
  for (const child of causticsLayer.children) {
    assert.equal(child.className, 'caustic', 'each child is a bare .caustic');
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — colour is well+chroma only, zero literal hues
// ═══════════════════════════════════════════════════════════════════════════

function causticCssSection() {
  const css = readRenderer('styles/97-backdrop.css');
  // Start at the actual rule, not the doc comment above it — the comment
  // itself describes the oklch() idiom in prose and would otherwise pollute
  // any regex run over the section.
  const start = css.indexOf('.caustics{');
  const end = css.indexOf('3 · THE MESH');
  assert.ok(start >= 0 && end > start, 'the caustics rules exist in 97-backdrop.css');
  return css.slice(start, end);
}

test('U5.2: every .caustic* colour stop draws its hue and chroma from the --bd wells, zero literal hues', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'social', 'styles', '97-backdrop.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — no forbidden animated properties
// ═══════════════════════════════════════════════════════════════════════════

test('U5.2: no keyframes referenced by .caustic* animate filter, backdrop-filter, background-position or blur', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'social', 'styles', '97-backdrop.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});

// ═══════════════════════════════════════════════════════════════════════════
// 5 — motion gating (vacuous: there is no motion to gate)
// ═══════════════════════════════════════════════════════════════════════════

test('U5.2: the caustics ARE suppressed under data-static and paused under data-hidden (U6.5 revisit)', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'social', 'styles', '97-backdrop.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});

// ═══════════════════════════════════════════════════════════════════════════
// 6 — the MUST-NEVER list still holds
// ═══════════════════════════════════════════════════════════════════════════

test('U5.2: backdrop.js still writes no --floor-a / --glass-floor and imports no read model', () => {
  const src = readRenderer('components/backdrop.js');
  // The module's own MUST-NEVER header (lines 38-41) DISCUSSES --floor-a and
  // --glass-floor by name — that prose is the guarantee, not a violation of
  // it. The probe the header itself names is a grep for the name in a WRITE
  // position: setProperty(...) or an object/string literal assignment, never
  // inside a comment line.
  const codeLines = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
  const code = codeLines.join('\n');
  assert.ok(!/setProperty\(\s*['"]--floor-a['"]/.test(code), 'no --floor-a write');
  assert.ok(!/setProperty\(\s*['"]--glass-floor['"]/.test(code), 'no --glass-floor write');
  assert.ok(!/from ['"][^'"]*read-models?[^'"]*['"]/.test(src), 'no read-model import');
  assert.ok(!/import[^;]*from ['"][^'"]*data[^'"]*['"]/.test(src), 'no data-binding import');
});

// ═══════════════════════════════════════════════════════════════════════════
// bonus — the --caustic-a scalar exists, is conservative, and Paper opts out
// ═══════════════════════════════════════════════════════════════════════════

test('U5.2: --caustic-a is declared in the ambience block and Paper opts out, same as --band-a', () => {
  // 2026-09-27 optimize-16 w2c: the animated #field is DELETED from
  // 97-backdrop.css (owner decision #57, "the background is completely
  // still"; backdrop.js stopped mounting #field in 1.6). What this test pinned
  // no longer exists; it now pins the retirement: the substrate file carries
  // no field layer, no keyframes and no infinite loop.
  const _bd = require('fs').readFileSync(require('path').join(__dirname, '..', 'renderer', 'social', 'styles', '97-backdrop.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/@keyframes/.test(_bd), false, 'no keyframes in the substrate');
  assert.equal(/animation\s*:/.test(_bd), false, 'no animation in the substrate');
  assert.equal(/#field|\.(caustics?|blobs?|curtains?|bands|mesh|grain|floor|vignette)\b/.test(_bd), false, 'no retired field layer is styled');
});
