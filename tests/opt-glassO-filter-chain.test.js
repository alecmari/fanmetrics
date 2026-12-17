'use strict';

// tests/opt-glassO-filter-chain.test.js
//
// Glass O (2026-09-24 optimize-16) · the lens filter chain must consume the
// frost mask ONCE.
//
// MEASURED CAUSE (live audit copy, CDP frame timing over a scripted 5,000px
// scroll, 120 Hz display): the sidebar lens (224×826) ran
//   feImage → feDisplacementMap → feGaussianBlur → feColorMatrix
//   → (soft IN fmask) + (disp OUT fmask) summed by feComposite arithmetic.
// Toggling one primitive at a time showed the displacement, the blur and the
// map were each cheap; the cost appeared only when the mask fed TWO branches
// (IN + OUT, also via feMerge or an arithmetic mask). Music release went from
// 19-32 frames over 16.7ms to 3-6, Audience from 24-31 to 5-7, in all three
// themes, by replacing the pair with `(soft IN fmask) OVER disp`.
//
// That is the same image: over(softIn, disp) = soft·m + disp·(1 − m) when the
// backdrop is opaque, which is what the old sum computed (live pixel diff:
// sidebar max Δ 2/255). These tests pin the chain shape and the algebra so a
// later edit cannot quietly bring the second masked branch back.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const GLASS_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'glass.js');
const GLASS_URL = pathToFileURL(GLASS_PATH).href;

/* A minimal createElementNS shim: buildFilter only creates elements, sets
   attributes and appends children. */
function installSvgShim() {
  const prev = global.document;
  const mk = (tag) => {
    const el = {
      tagName: tag,
      attrs: {},
      children: [],
      setAttribute(k, v) { el.attrs[k] = String(v); },
      setAttributeNS(_ns, k, v) { el.attrs[k] = String(v); },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attrs, k) ? el.attrs[k] : null; },
      appendChild(c) { el.children.push(c); return c; },
    };
    return el;
  };
  global.document = { documentElement: {}, createElementNS: (_ns, tag) => mk(tag) };
  return () => { global.document = prev; };
}

async function chain() {
  const restore = installSvgShim();
  try {
    const g = await import(`${GLASS_URL}?glassO=${Date.now()}-${Math.random()}`);
    return g.buildFilter('lgf-test', 224, 826, 'data:image/png;base64,AAAA', 12, 44, 5.4);
  } finally {
    restore();
  }
}

test('buildFilter emits the six-primitive chain ending in ONE composite over', async () => {
  const f = await chain();
  assert.equal(f.tagName, 'filter');
  assert.deepEqual(
    f.children.map((c) => c.tagName + (c.attrs.operator ? ':' + c.attrs.operator : '')),
    ['feImage', 'feDisplacementMap', 'feGaussianBlur', 'feColorMatrix', 'feComposite:in', 'feComposite:over'],
  );
  const last = f.children[f.children.length - 1];
  assert.equal(last.attrs.in, 'softIn', 'the frosted branch is the source');
  assert.equal(last.attrs.in2, 'disp', 'composited over the unblurred refraction');
  assert.equal(last.attrs.result, undefined, 'the final primitive is the filter output');
});

test('the frost mask is consumed exactly once; no second masked branch', async () => {
  const f = await chain();
  const uses = (name) => f.children.filter((c) => c.attrs.in === name || c.attrs.in2 === name).length;
  assert.equal(uses('fmask'), 1, 'fmask feeds one primitive — two consumers is the measured cost');
  for (const c of f.children) {
    assert.notEqual(c.tagName, 'feMerge', 'feMerge of the masked pair applies (1 − m) twice (a dark ring)');
    assert.notEqual(c.attrs.operator, 'out', 'no OUT branch — the mask would be read twice');
    assert.notEqual(c.attrs.operator, 'arithmetic', 'no arithmetic re-join of two masked branches');
  }
});

test('the refraction is intact: displacement from the map, blur of the displaced image, blue-channel mask', async () => {
  const f = await chain();
  const [im, dm, gb, cm, comp] = f.children;
  assert.equal(im.attrs.result, 'map');
  assert.equal(dm.attrs.in, 'SourceGraphic');
  assert.equal(dm.attrs.in2, 'map');
  assert.equal(dm.attrs.xChannelSelector, 'R');
  assert.equal(dm.attrs.yChannelSelector, 'G');
  assert.equal(dm.attrs.result, 'disp');
  assert.equal(gb.attrs.in, 'disp');
  assert.equal(gb.attrs.result, 'soft');
  assert.equal(cm.attrs.in, 'map');
  assert.equal(cm.attrs.values.replace(/\s+/g, ' ').trim(), '0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0', 'alpha = the map blue channel');
  assert.equal(cm.attrs.result, 'fmask');
  assert.equal(comp.attrs.in, 'soft');
  assert.equal(comp.attrs.in2, 'fmask');
  assert.equal(comp.attrs.result, 'softIn');
  assert.equal(f.attrs.filterUnits, 'userSpaceOnUse');
  assert.equal(f.attrs.primitiveUnits, 'userSpaceOnUse');
});

test('OVER equals the retired IN + OUT sum on an opaque backdrop (premultiplied algebra)', () => {
  // Premultiplied RGBA per the SVG compositing model.
  const inOp = (a, m) => a.map((v) => v * m);                       // A in mask(alpha m)
  const outOp = (a, m) => a.map((v) => v * (1 - m));                // A out mask
  const over = (a, b) => a.map((v, i) => v + b[i] * (1 - a[3]));    // A over B
  const add = (a, b) => a.map((v, i) => v + b[i]);                  // arithmetic k2=k3=1
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 500; i++) {
    const soft = [rnd(), rnd(), rnd(), 1];
    const disp = [rnd(), rnd(), rnd(), 1];
    const m = rnd();
    const oldPx = add(outOp(disp, m), inOp(soft, m));
    const newPx = over(inOp(soft, m), disp);
    for (let c = 0; c < 4; c++) assert.ok(Math.abs(oldPx[c] - newPx[c]) < 1e-12, `channel ${c} differs at m=${m}`);
  }
});

test('source: buildFilter carries no arithmetic/OUT composite and the reason is written down', () => {
  const src = fs.readFileSync(GLASS_PATH, 'utf8');
  const body = src.slice(src.indexOf('export function buildFilter'), src.indexOf('return f;', src.indexOf('export function buildFilter')));
  assert.ok(body.length > 0);
  assert.doesNotMatch(body, /operator:\s*'arithmetic'/);
  assert.doesNotMatch(body, /operator:\s*'out'/);
  assert.match(body, /operator:\s*'over'/);
  assert.match(src, /Glass O \(optimize-16\): the\s+mask must be consumed ONCE/);
});
