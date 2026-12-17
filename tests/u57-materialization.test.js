'use strict';

// tests/u57-materialization.test.js
//
// UNITS U5.7 + U5.8 — physical materialization, and immediate causal response.
//
// AUDIT §8.7 "source-anchored popovers and sheets should arrive through a
// coupled scale, blur, refraction, and shadow change rather than opacity alone;
// dismissal must reverse to the same source, and interruption must continue
// from the visible state instead of jumping to a logical endpoint."
//
// AUDIT §8.8 "press/focus feedback should begin on pointer-down or key-down …
// Reserve elastic overshoot for genuinely momentum-driven gestures; ordinary
// menus and palettes should remain critically damped."
//
// THE GATES, ONE NAMED TEST EACH
//
//   1  four channels move, and they move MONOTONICALLY. An implementation that
//      ramped opacity and left scale/diffusion/refraction/shadow at rest fails
//      here, which is the entire point of the assertion: the audit's complaint
//      is not "there is no motion", it is "the motion is opacity".
//   2  frame 0's transform-origin resolves to the SOURCE anchor, and the final
//      transform is identity.
//   3  reversal identity: dismissal visits the same path, terminating at the
//      same source, from the same origin.
//   4  interruption at 40%: the first out-frame IS the last in-frame, and
//      neither phase reverses direction inside itself.
//   5  no input lockout: pointer-events is never `none` on any frame, the
//      trigger is never disabled, and the travel-start hook (where the Wave-3
//      focus contract installs its trap) has run before frame 0 completes.
//   6  source assert: nothing in the new module or the touched CSS transitions
//      or animates a banned property.
//   7  a full open/close cycle generates ZERO canvases — makeDisplacementMap is
//      never reached, because the travel is a transform and a transform never
//      moves the geometry key.
//   8  reduced motion: exactly ONE state application, zero intermediate frames.
//   9  CRITICAL never overshoots on any channel; MOMENTUM has zero call sites.
//  10  pointerdown compresses BEFORE click; Enter/Space do the same; release
//      restores.
//  11  token purity: no raw duration or cubic-bezier literals.
//  12  the Wave-3 focus contract keeps its roster + API (asserted in u59).
//  13  the neighbouring engines' test files still exist, still load their
//      engine, and have not lost cases; that they PASS is `npm test`'s job.
//
// No jsdom in this repo — the DOM work runs against the same hand-rolled shim
// idiom tests/u55-size-tiers.test.js and tests/u56-context-response.test.js
// use, extended with a DRIVEN CLOCK (materialize.js is a rAF loop, so a shim
// that runs callbacks synchronously at t=0 could not observe a single frame).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (...p) => path.join(ROOT, ...p);
const read = (...p) => fs.readFileSync(R(...p), 'utf8');

const MATERIALIZE_SRC = read('renderer', 'social', 'components', 'materialize.js');
const POPOVER_CSS = read('renderer', 'social', 'styles', '11-popover.css');
const PALETTE_CSS = read('renderer', 'social', 'styles', '10-command-palette.css');
const SHELL_MOTION_CSS = read('renderer', 'social', 'styles', '25-shell-motion.css');

// Source assertions are about CODE, never about prose — this module documents
// the properties it must never animate at length, precisely BECAUSE it must
// never animate them, and a raw-text scan would fail on its own rationale.
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
const cssCode = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '');

/* ═══════════════════════════════════════════════════════════════════════════
   THE SPEC, RESTATED INDEPENDENTLY

   These numbers are DUPLICATED from materialize.js on purpose. A test that
   imported the module's own constants and compared them to themselves would
   pass against any path at all; restating the path here is what makes tests
   1/3/9 assertions about a specification rather than about an identity.
   ═══════════════════════════════════════════════════════════════════════════ */
// 2026-09-25 optimize-16 w1a: DESIGN-1.6 §3.2 — displacement and blur ramp
// from 0 to rest (they used to start at 35% / 30% of rest).
const SPEC = { scale: 0.92, opacity: 0, blurF: 0, refractF: 0, shadow: 0.30 };
const REST_BLUR = 20;      // --g-blur, seeded into the shim sheet below
const REST_REFRACT = 1.9;  // --g-refract, the .lg--overlay md rung

function expectedAt(u) {
  const lerp = (a, b) => a + (b - a) * u;
  return {
    scale: lerp(SPEC.scale, 1),
    opacity: lerp(SPEC.opacity, 1),
    blur: REST_BLUR * lerp(SPEC.blurF, 1),
    refract: REST_REFRACT * lerp(SPEC.refractF, 1),
    shadow: lerp(SPEC.shadow, 1),
  };
}

/** The four channels §8.7 names. Opacity is deliberately NOT one of them. */
const CHANNELS = ['scale', 'blur', 'refract', 'shadow'];

/* ═══════════════════════════════════════════════════════════════════════════
   THE DOM SHIM
   ═══════════════════════════════════════════════════════════════════════════ */

let CLOCK = 0;
let RAF = new Map();
let RAF_ID = 0;
let CANVASES = 0;
let CREATED = [];
let LISTENERS = [];

function tick(dtMs) {
  CLOCK += dtMs;
  const due = [...RAF.entries()];
  RAF = new Map();
  for (const [, fn] of due) fn(CLOCK);
}

function makeStyle() {
  const props = new Map();
  const camel = new Map();
  return {
    props,
    camel,
    getPropertyValue(k) {
      if (props.has(k)) return props.get(k);
      return camel.has(k) ? camel.get(k) : '';
    },
    setProperty(k, v) { props.set(k, String(v)); },
    removeProperty(k) { props.delete(k); camel.delete(k); },
    get transform() { return camel.get('transform') || ''; },
    set transform(v) { camel.set('transform', String(v)); },
    get transformOrigin() { return camel.get('transform-origin') || ''; },
    set transformOrigin(v) { camel.set('transform-origin', String(v)); },
    get opacity() { return camel.get('opacity') || ''; },
    set opacity(v) { camel.set('opacity', String(v)); },
    get pointerEvents() { return camel.get('pointer-events') || ''; },
    set pointerEvents(v) { camel.set('pointer-events', String(v)); },
    get position() { return camel.get('position') || ''; },
    set position(v) { camel.set('position', String(v)); },
    get width() { return camel.get('width') || ''; },
    set width(v) { camel.set('width', String(v)); },
    get height() { return camel.get('height') || ''; },
    set height(v) { camel.set('height', String(v)); },
    get overflow() { return camel.get('overflow') || ''; },
    set overflow(v) { camel.set('overflow', String(v)); },
    get backdropFilter() { return camel.get('backdrop-filter') || ''; },
    set backdropFilter(v) { camel.set('backdrop-filter', String(v)); },
    get webkitBackdropFilter() { return camel.get('-webkit-backdrop-filter') || ''; },
    set webkitBackdropFilter(v) { camel.set('-webkit-backdrop-filter', String(v)); },
  };
}

// A deliberately small selector engine: enough for `tag`, `.class`,
// `[attr]`, `[attr="value"]` and comma lists, which is the whole vocabulary
// materialize.js and glass.js use in `closest`/`querySelector`.
function matchesSimple(node, sel) {
  const s = sel.trim();
  if (!s) return false;
  const parts = s.match(/^([a-zA-Z][\w-]*)?((?:\.[\w-]+|\[[^\]]+\])*)$/);
  if (!parts) return false;
  if (parts[1] && node.tagName !== parts[1].toUpperCase()) return false;
  const rest = parts[2] || '';
  const re = /\.([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
  let m;
  while ((m = re.exec(rest))) {
    if (m[1]) { if (!node.classList.contains(m[1])) return false; }
    else {
      const have = node.getAttribute(m[2]);
      if (have == null) return false;
      if (m[3] !== undefined && have !== m[3]) return false;
    }
  }
  return true;
}
const matches = (node, sel) => String(sel).split(',').some((s) => matchesSimple(node, s));

function makeNode(tag, attrs) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, attrs),
    style: makeStyle(),
    children: [],
    parentNode: null,
    disabled: false,
    _box: null,
    appendChild(c) { c.parentNode = node; node.children.push(c); return c; },
    insertBefore(c, before) {
      c.parentNode = node;
      const i = before ? node.children.indexOf(before) : -1;
      if (i < 0) node.children.push(c); else node.children.splice(i, 0, c);
      return c;
    },
    remove() {
      if (!node.parentNode) return;
      const i = node.parentNode.children.indexOf(node);
      if (i >= 0) node.parentNode.children.splice(i, 1);
      node.parentNode = null;
    },
    get firstElementChild() { return node.children[0] || null; },
    get isConnected() {
      let n = node;
      while (n.parentNode) n = n.parentNode;
      return n.tagName === 'HTML' || n.tagName === 'BODY';
    },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(node.attrs, k) ? node.attrs[k] : null; },
    setAttribute(k, v) { node.attrs[k] = String(v); },
    setAttributeNS(_ns, k, v) { node.attrs[k] = String(v); },
    removeAttribute(k) { delete node.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(node.attrs, k); },
    // TRANSFORM-AWARE, on purpose. In a real browser getBoundingClientRect()
    // returns the box AFTER transforms, while offsetWidth/offsetHeight return
    // the untransformed LAYOUT box. A shim that ignores `transform: scale()`
    // makes gate 7 below tautological — the rect and the layout box would agree
    // frame by frame, so keying the displacement map on either one would pass.
    // Honouring the scale is what makes that gate load-bearing: with the old
    // rect-based keying it fails, reporting 17 canvases for one cycle.
    getBoundingClientRect() {
      const b = node._box || { left: 0, top: 0, width: 0, height: 0 };
      const m = /scale\(\s*([0-9.]+)\s*\)/.exec(node.style.transform || '');
      const k = m ? parseFloat(m[1]) : 1;
      const s = Number.isFinite(k) ? k : 1;
      const width = b.width * s;
      const height = b.height * s;
      return {
        left: b.left, top: b.top, width, height,
        right: b.left + width, bottom: b.top + height,
      };
    },
    get offsetWidth() { return (node._box && node._box.width) || 0; },
    get offsetHeight() { return (node._box && node._box.height) || 0; },
    querySelector(sel) {
      for (const c of node.children) {
        if (matches(c, sel)) return c;
        const deep = c.querySelector(sel);
        if (deep) return deep;
      }
      return null;
    },
    querySelectorAll() { return []; },
    closest(sel) {
      let n = node;
      while (n) { if (n.classList && matches(n, sel)) return n; n = n.parentNode; }
      return null;
    },
  };
  const classes = new Set(String((attrs && attrs.class) || '').split(/\s+/).filter(Boolean));
  node.classList = {
    add: (...c) => c.forEach((x) => classes.add(x)),
    remove: (...c) => c.forEach((x) => classes.delete(x)),
    contains: (c) => classes.has(c),
  };
  Object.defineProperty(node, 'className', {
    get: () => [...classes].join(' '),
    set: (v) => { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
  });
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  node.dataset = new Proxy({}, {
    get: (_t, k) => (typeof k === 'string' ? node.attrs[dashed(k)] : undefined),
    set: (_t, k, v) => { node.attrs[dashed(k)] = String(v); return true; },
    has: (_t, k) => Object.prototype.hasOwnProperty.call(node.attrs, dashed(k)),
    deleteProperty: (_t, k) => { delete node.attrs[dashed(k)]; return true; },
  });
  return node;
}

function makeCanvas() {
  CANVASES++;
  const cv = makeNode('canvas');
  cv.getContext = () => ({
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData: () => {},
  });
  cv.toDataURL = () => 'data:image/png;base64,AA==';
  return cv;
}

const SHEET = {
  '--g-blur': `${REST_BLUR}px`,
  '--g-refract': String(REST_REFRACT),
  '--g-bezel': '9',
  '--g-thickness': '14',
  '--g-sat': '1.5',
  '--g-bright': '1.01',
  '--g-content': '1',
  // 1.9 F3: five speeds. A menu opens and closes on --dur-fast, the palette
  // and sheets arrive on --dur-slow, Reduce Motion fades over --dur-fast, the
  // press returns over --dur-slow.
  '--dur-micro': '90ms',
  '--dur-fast': '120ms',
  '--dur': '180ms',
  '--dur-slow': '280ms',
  '--dur-chart': '600ms',
  '--scale-press': '0.972',
  borderTopLeftRadius: '14px',
  pointerEvents: 'auto',
};

function installDom(opts) {
  const o = opts || {};
  CLOCK = 0;
  RAF = new Map();
  RAF_ID = 0;
  CANVASES = 0;
  CREATED = [];
  LISTENERS = [];

  const docEl = makeNode('html', { 'data-mode': 'light' });
  const body = makeNode('body');
  docEl.appendChild(body);
  const glassNodes = [];

  const doc = {
    documentElement: docEl,
    body,
    visibilityState: 'visible',
    hasFocus: () => true,
    createElement(t) {
      const tag = String(t).toLowerCase();
      CREATED.push(tag);
      return tag === 'canvas' ? makeCanvas() : makeNode(tag);
    },
    createElementNS(_ns, t) { CREATED.push(String(t).toLowerCase()); return makeNode(t); },
    getElementById() { return null; },
    querySelector() { return null; },
    querySelectorAll(sel) { return sel === '.lg[data-glass]' ? glassNodes.slice() : []; },
    addEventListener(type, fn, opt) { LISTENERS.push({ type, fn, opt }); },
    removeEventListener() {},
    _glassNodes: glassNodes,
  };

  globalThis.document = doc;
  globalThis.getComputedStyle = (el) => {
    const inline = (k) => (el && el.style ? el.style.getPropertyValue(k) : '');
    const val = (k) => { const i = inline(k); return (i !== '' && i != null) ? i : (SHEET[k] !== undefined ? SHEET[k] : ''); };
    return {
      getPropertyValue: val,
      get pointerEvents() { return val('pointer-events') || SHEET.pointerEvents; },
      get borderTopLeftRadius() { return SHEET.borderTopLeftRadius; },
    };
  };
  globalThis.CSS = { supports: () => true };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.performance = { now: () => CLOCK };
  globalThis.requestAnimationFrame = (fn) => { const id = ++RAF_ID; RAF.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => { RAF.delete(id); };
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
  globalThis.matchMedia = (q) => ({
    get matches() { return /prefers-reduced-motion/.test(q) ? !!o.reducedMotion : false; },
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  return { doc, docEl, body };
}

/** A `#pop`-shaped overlay surface, positioned and beaked exactly as
 *  components/popover.js:217 `positionPopover` leaves it. */
function makeSurface(env, beak) {
  const el = makeNode('div', { id: 'pop', class: 'pop lg lg--overlay', 'data-glass': '' });
  el._box = { left: 300, top: 200, width: 280, height: 160 };
  el.setAttribute('data-beak', beak || 'up');
  el.style.setProperty('--beak-pos', '46px');
  env.body.appendChild(el);
  return el;
}

const mod = () => import('../renderer/social/components/materialize.js');

/** Record every frame of a travel, driven by an explicit clock. */
function runTravel(fn, surface, opts, steps) {
  const frames = [];
  const handle = fn(surface, null, { ...(opts || {}), onFrame: (f) => frames.push(f) });
  for (let i = 0; i < (steps || 60) && RAF.size; i++) tick(16);
  return { handle, frames };
}

const near = (a, b, tol) => Math.abs(a - b) <= (tol === undefined ? 1e-6 : tol);

/* ═══════════════════════════════════════════════════════════════════════════
   1 · FOUR COUPLED CHANNELS, NOT OPACITY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-1 · materializeIn moves scale, diffusion, refraction AND shadow monotonically', async () => {
  const env = installDom();
  const { materializeIn } = await mod();
  const el = makeSurface(env);
  const { frames } = runTravel(materializeIn, el);

  assert.ok(frames.length >= 4, `a travel is more than a state change (got ${frames.length} frames)`);

  for (const ch of CHANNELS) {
    const series = frames.map((f) => f[ch]);
    for (let i = 1; i < series.length; i++) {
      assert.ok(series[i] >= series[i - 1] - 1e-9,
        `${ch} is monotone non-decreasing on the way in (frame ${i}: ${series[i - 1]} -> ${series[i]})`);
    }
    // THE OPACITY-ALONE REFUTATION. Each channel must actually TRAVEL — a
    // channel pinned at its resting value for the whole arrival is the
    // §8.7 defect, and it is invisible to a monotonicity check alone.
    const span = series[series.length - 1] - series[0];
    assert.ok(span > 0.01, `${ch} genuinely travels (span ${span})`);
  }

  // …and the four are COUPLED: they all move on the same frames, not in
  // sequence. Every intermediate frame moves every channel.
  for (let i = 1; i < frames.length - 1; i++) {
    for (const ch of CHANNELS) {
      assert.ok(frames[i][ch] > frames[i - 1][ch],
        `frame ${i} advances ${ch} together with the rest`);
    }
  }

  // The auxiliaries agree with the travel rather than fighting it, and both
  // land on their identity value.
  assert.ok(frames[0].energy > frames[frames.length - 1].energy, '--g-energy decays into rest');
  assert.equal(frames[frames.length - 1].energy, 0, '--g-energy is 0 at rest (identity)');
  assert.equal(frames[frames.length - 1].recede, 0, '--g-recede is 0 at rest (identity)');
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE SOURCE ANCHOR
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-2 · frame 0 is anchored at the source and the travel ends at identity', async () => {
  const env = installDom();
  const { materializeIn } = await mod();

  // `data-beak="up"` — the trigger is ABOVE the box, so the origin is the box's
  // TOP edge at --beak-pos, which is positionPopover's own anchor and NOT a
  // second geometry computed here.
  const up = makeSurface(env, 'up');
  const a = runTravel(materializeIn, up);
  assert.equal(a.frames[0].transformOrigin, '46px 0px', 'origin = (--beak-pos, top) when the beak points up');
  assert.ok(near(a.frames[0].scale, SPEC.scale), 'frame 0 starts collapsed toward the source');
  assert.equal(up.style.transform, '', 'at rest the surface carries NO inline transform (identity)');
  assert.equal(up.style.opacity, '', 'at rest the inline opacity is handed back to the cascade');

  // Flip-above: the beak flips with the box, so the origin moves to the BOTTOM
  // edge. Same anchor pair, no second answer.
  const env2 = installDom();
  const down = makeSurface(env2, 'down');
  const b = runTravel(materializeIn, down);
  assert.equal(b.frames[0].transformOrigin, '46px 160px', 'origin = (--beak-pos, bottom) when the beak points down');

  // No beak at all: the rect fallback, projected into the surface's own space.
  const env3 = installDom();
  const bare = makeNode('div', { class: 'lg lg--overlay' });
  bare._box = { left: 300, top: 200, width: 280, height: 160 };
  env3.body.appendChild(bare);
  const frames = [];
  materializeIn(bare, { left: 380, top: 180, width: 20, height: 20 }, { onFrame: (f) => frames.push(f) });
  assert.equal(frames[0].transformOrigin, '90px 0px', 'the rect anchor lands at the trigger centre, clamped into the box');
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 · REVERSAL IDENTITY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-3 · dismissal traverses the same path reversed, to the same source', async () => {
  const env = installDom();
  const { materializeIn, materializeOut } = await mod();
  const el = makeSurface(env);

  const inRun = runTravel(materializeIn, el);
  const outRun = runTravel(materializeOut, el);

  // Same origin, both directions. A dismissal that scaled about a different
  // point would not be returning to the source it came from.
  assert.equal(outRun.frames[0].transformOrigin, inRun.frames[0].transformOrigin,
    'the reversal is pinned to the same anchor');

  // SAME PATH, sampled by path position. Time re-parametrisation is not a path
  // difference; visiting different channel values at the same u would be.
  for (const f of outRun.frames) {
    const want = expectedAt(f.u);
    for (const ch of CHANNELS) {
      assert.ok(near(f[ch], want[ch], 1e-4),
        `out-frame at u=${f.u.toFixed(4)} is on the in-path for ${ch} (${f[ch]} vs ${want[ch]})`);
    }
  }

  // …swept the other way, and terminating AT the source.
  for (let i = 1; i < outRun.frames.length; i++) {
    assert.ok(outRun.frames[i].u <= outRun.frames[i - 1].u + 1e-9, 'u sweeps back monotonically');
  }
  const last = outRun.frames[outRun.frames.length - 1];
  assert.equal(last.u, 0, 'the reversal terminates at the source, not partway');
  assert.ok(near(last.scale, SPEC.scale), 'the terminal scale IS the source scale');
  assert.equal(el.style.opacity, '0', 'the dismissed surface is fully out');

  // FRAME SAMPLE TABLE (reported in the unit return).
  const sample = (fr) => fr.map((f) => [f.u, f.scale, f.blur, f.refract, f.shadow]);
  assert.ok(sample(inRun.frames).length && sample(outRun.frames).length);
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 · INTERRUPTION AT 40%
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-4 · reversing mid-arrival continues from the visible state', async () => {
  const env = installDom();
  const { materializeIn, materializeOut, isTraveling } = await mod();
  const el = makeSurface(env);

  const inFrames = [];
  materializeIn(el, null, { onFrame: (f) => inFrames.push(f) });
  // 1.9 F3: the arrival rides --dur-fast (120ms in the shim sheet); four 16ms
  // ticks land about half-way along the path.
  for (let i = 0; i < 4; i++) tick(16);
  assert.ok(isTraveling(el), 'the arrival is still in flight at 40%');

  const lastIn = inFrames[inFrames.length - 1];
  assert.ok(lastIn.u > 0.2 && lastIn.u < 1, `interrupted mid-path (u=${lastIn.u})`);

  const outFrames = [];
  const hOut = materializeOut(el, null, { onFrame: (f) => outFrames.push(f) });
  const firstOut = outFrames[0];

  // NO JUMP. The first out-frame is not "the logical endpoint, then back" — it
  // is literally where the eye already was.
  assert.equal(firstOut.transform, lastIn.transform, 'the first out-frame transform equals the last in-frame');
  assert.equal(firstOut.transformOrigin, lastIn.transformOrigin, 'and about the same origin');
  for (const ch of CHANNELS) {
    assert.ok(near(firstOut[ch], lastIn[ch]), `${ch} is continuous across the reversal`);
  }
  assert.ok(near(firstOut.u, lastIn.u), 'the reversal starts at the interrupted path position');

  for (let i = 0; i < 40 && RAF.size; i++) tick(16);

  // NO VELOCITY SIGN FLIP INSIDE EITHER PHASE. The reversal itself is the one
  // intended change of direction; a phase that reversed inside itself would be
  // a bounce, which is what §8.8 forbids for a critically damped surface.
  const signs = (fr, ch) => {
    const out = [];
    for (let i = 1; i < fr.length; i++) {
      const d = fr[i][ch] - fr[i - 1][ch];
      if (Math.abs(d) > 1e-9) out.push(Math.sign(d));
    }
    return out;
  };
  for (const ch of CHANNELS) {
    assert.deepEqual([...new Set(signs(inFrames, ch))], [1], `${ch} only ever advances during the arrival`);
    assert.deepEqual([...new Set(signs(outFrames, ch))], [-1], `${ch} only ever retreats during the dismissal`);
  }

  // The reversal covers the REMAINING path, not a full close's worth of time —
  // that proportionality is what stops an interruption reading as a stall.
  // 1.9 F3: open and close are both --dur-fast (120ms in the shim) now, so the
  // proportionality is pinned on the handle's own duration: the remaining
  // fraction of the path times a full close.
  assert.ok(Math.abs(hOut.durationMs - 120 * lastIn.u) < 1, `the reversal is scaled to the distance still to travel (${hOut.durationMs}ms for u=${lastIn.u})`);
  assert.equal(outFrames[outFrames.length - 1].u, 0, 'and still terminates at the source');
  assert.equal(isTraveling(el), false, 'nothing is left running');
});

test('U5.7-4b · interrupt() parks the surface where it is and reports it', async () => {
  const env = installDom();
  const { materializeIn, interrupt, isTraveling } = await mod();
  const el = makeSurface(env);

  const frames = [];
  materializeIn(el, null, { onFrame: (f) => frames.push(f) });
  for (let i = 0; i < 4; i++) tick(16);

  const before = el.style.transform;
  const parked = interrupt(el);
  assert.ok(parked && parked.u > 0 && parked.u < 1, 'interrupt reports the live path position');
  assert.equal(el.style.transform, before, 'interrupt RESETS NOTHING — the surface stays where it was');
  assert.equal(isTraveling(el), false, 'the driver has stopped');

  const n = frames.length;
  for (let i = 0; i < 10; i++) tick(16);
  assert.equal(frames.length, n, 'and no further frame is applied');
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 · NO INPUT LOCKOUT
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-5 · a travelling surface stays clickable and its trigger stays enabled', async () => {
  const env = installDom();
  const { materializeIn, materializeOut } = await mod();
  const el = makeSurface(env);
  const trigger = makeNode('button', { 'data-action': 'pop' });
  env.body.appendChild(trigger);

  let startedAtFrame = -1;
  let frameCount = 0;
  const check = (f) => {
    frameCount++;
    assert.notEqual(f.pointerEvents, 'none', 'pointer-events is never none mid-travel');
    assert.equal(f.disabled, false, 'the trigger is never disabled mid-travel');
  };
  materializeIn(el, null, {
    trigger,
    // THE WAVE-3 FOCUS CONTRACT, consumed. focusFirstIn belongs at travel
    // START; onStart fires synchronously, ahead of frame 0.
    onStart: () => { startedAtFrame = frameCount; },
    onFrame: check,
  });
  assert.equal(startedAtFrame, 0, 'the travel-start hook runs BEFORE the first frame completes');
  for (let i = 0; i < 20 && RAF.size; i++) tick(16);

  let outStart = -1;
  frameCount = 0;
  materializeOut(el, null, { trigger, onStart: () => { outStart = frameCount; }, onFrame: check });
  assert.equal(outStart, 0, 'opener restoration is likewise available at dismissal START');
  for (let i = 0; i < 20 && RAF.size; i++) tick(16);

  // The module NEVER writes the two properties that would produce a lockout.
  const src = code(MATERIALIZE_SRC);
  assert.equal(/pointerEvents\s*=/.test(src), false, 'materialize.js never assigns pointer-events');
  assert.equal(/\.disabled\s*=/.test(src), false, 'materialize.js never disables anything');
  assert.equal(/setAttribute\(\s*['"](?:inert|disabled)['"]/.test(src), false, 'and never marks a node inert or disabled');
  assert.equal(/pointer-events\s*:\s*none/.test(cssCode(POPOVER_CSS)), false,
    '11-popover.css never takes pointer-events away either');
});

/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE BANNED PROPERTIES
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-6 · nothing transitions or animates a layout or filter property', async () => {
  const BANNED = ['width', 'height', 'top', 'left', 'inset', 'padding', 'margin', 'filter', 'backdrop-filter'];

  for (const [name, css] of [['11-popover.css', POPOVER_CSS], ['10-command-palette.css', PALETTE_CSS], ['25-shell-motion.css', SHELL_MOTION_CSS]]) {
    const body = cssCode(css);
    const decls = body.match(/(?:^|[;{])\s*transition[^;}]*/g) || [];
    for (const d of decls) {
      for (const b of BANNED) {
        assert.equal(new RegExp(`(^|[\\s,:])${b}(\\s|,|$)`).test(d), false,
          `${name}: no transition targets ${b} — found in "${d.trim()}"`);
      }
      assert.equal(/\ball\b/.test(d), false, `${name}: no \`transition: all\` — found in "${d.trim()}"`);
    }
    // `animation: <name> …` cannot name a property, but a @keyframes block in
    // one of these files could still drive one.
    const kf = body.match(/@keyframes[\s\S]*?\{[\s\S]*?\n\}/g) || [];
    for (const k of kf) {
      for (const b of BANNED) {
        assert.equal(new RegExp(`(^|[\\s;{])${b}\\s*:`).test(k), false, `${name}: no @keyframes drives ${b}`);
      }
    }
  }

  // The JS half: the module drives transform/opacity/custom properties and
  // nothing else. A write to any banned property here would defeat every CSS
  // assertion above.
  const src = code(MATERIALIZE_SRC);
  for (const b of ['width', 'height', 'top', 'left', 'inset', 'padding', 'margin']) {
    assert.equal(new RegExp(`style\\.${b}\\s*=`).test(src), false, `materialize.js never writes style.${b}`);
  }
  assert.equal(/style\.(backdrop|webkitBackdrop)?[Ff]ilter\s*=/.test(src), false,
    'materialize.js never writes a filter — the glass engine owns that');
  assert.equal(/setProperty\(\s*['"](?:width|height|top|left|inset|padding|margin|filter|backdrop-filter)['"]/.test(src), false,
    'and never sets one through setProperty either');

  // No will-change was introduced. The brief allows one with a MEASURED need;
  // none was measured, so none is present, and this pins that.
  assert.equal(/will-change/.test(cssCode(SHELL_MOTION_CSS) + cssCode(POPOVER_CSS)), false,
    'no new will-change in the touched CSS');
  assert.equal(/willChange/.test(src), false, 'no will-change from JS');
});

/* ═══════════════════════════════════════════════════════════════════════════
   7 · ZERO MAP REGENERATION
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-7 · a full open/close cycle regenerates no displacement map', async () => {
  const env = installDom();
  const glass = await import('../renderer/social/components/glass.js');
  const { materializeIn, materializeOut } = await mod();

  const el = makeSurface(env);
  env.doc._glassNodes.push(el);
  glass.initGlass();
  glass.mountGlass(el);
  glass.glassScan();

  // SETUP is allowed to build the map exactly once — that is what mounting a
  // lens IS. The claim under test is about the CYCLE that follows.
  assert.ok(CANVASES >= 1, 'the lens was genuinely built during setup (otherwise this test proves nothing)');
  const setupCanvases = CANVASES;
  CREATED = [];

  runTravel(materializeIn, el);
  runTravel(materializeOut, el);

  assert.equal(CANVASES, setupCanvases, 'ZERO canvases during a full materialize cycle');
  assert.equal(CREATED.filter((t) => t === 'canvas').length, 0, 'and none created by any other path');

  // THE KEYING ITSELF, pinned directly rather than only through the travel.
  // The cycle above takes materialize's narrow per-frame path (applyScale on
  // the travelling subtree), so on its own it would not notice a rebuild() that
  // keyed the map on the TRANSFORMED box. This drives the full-document pass
  // — the one every route change, theme change and detent change runs — across
  // twenty distinct scales, which is exactly what a rect-keyed map would treat
  // as twenty resizes. Failing-before: twenty regenerated maps; after: zero.
  const beforeKeying = CANVASES;
  for (let i = 0; i < 20; i++) {
    el.style.transform = `scale(${(0.80 + i * 0.01).toFixed(5)})`;
    glass.glassRefresh();
  }
  assert.equal(CANVASES, beforeKeying,
    'a transform is not a resize: glass.js keys its map on the LAYOUT box, so scaling regenerates nothing');
  el.style.removeProperty('transform');

  // The reason, pinned at the source: the travel is a TRANSFORM, and glass.js
  // keys its map on offsetWidth/offsetHeight/radius/bezel/thickness. Animating
  // width or height would move that key on every frame.
  const src = code(MATERIALIZE_SRC);
  assert.ok(/style\.transform\s*=/.test(src), 'the travel is expressed as a transform');
  assert.equal(/makeDisplacementMap/.test(src), false, 'materialize.js never reaches the map generator by name');
});

/* ═══════════════════════════════════════════════════════════════════════════
   8 · REDUCED MOTION
   ═══════════════════════════════════════════════════════════════════════════ */

// 2026-09-25 optimize-16 w1a: DESIGN-1.6 §3.4 retires the "no transition" cut.
// Reduce Motion is now a 150ms opacity fade that arrives at REST OPTICS: no
// scale, no optics ramp, and every frame sits at u = 1.
test('U5.7-8 · reduced motion is a fade at rest optics — no scale, no optics ramp', async () => {
  const env = installDom({ reducedMotion: true });
  const { materializeIn, materializeOut, isTraveling } = await mod();
  const el = makeSurface(env);

  const inFrames = [];
  const hIn = materializeIn(el, null, { onFrame: (f) => inFrames.push(f) });
  assert.equal(hIn.mode, 'fade', 'the travel runs the fade plan');
  for (let i = 0; i < 30 && RAF.size; i++) tick(16);
  assert.ok(inFrames.length >= 4, `the fade has frames (${inFrames.length})`);
  const rest = expectedAt(1);
  for (const f of inFrames) {
    assert.equal(f.u, 1, 'geometry is at rest on every frame');
    assert.equal(f.scale, 1, 'nothing scales under Reduce Motion');
    assert.ok(near(f.blur, rest.blur) && near(f.refract, rest.refract), 'optics are at rest, not ramping');
  }
  for (let i = 1; i < inFrames.length; i++) {
    assert.ok(inFrames[i].opacity >= inFrames[i - 1].opacity, 'opacity only rises');
  }
  assert.equal(inFrames[0].opacity, 0);
  assert.equal(inFrames[inFrames.length - 1].opacity, 1);
  assert.ok(hIn.durationMs >= 110 && hIn.durationMs <= 130, `about 120ms, --dur-fast (${hIn.durationMs})`);
  assert.equal(isTraveling(el), false, 'nothing is in flight once it lands');
  assert.equal(el.style.transform, '', 'the surface is simply at rest');

  const outFrames = [];
  materializeOut(el, null, { onFrame: (f) => outFrames.push(f) });
  for (let i = 0; i < 30 && RAF.size; i++) tick(16);
  for (const f of outFrames) assert.equal(f.scale, 1, 'the dismissal fades where it stands');
  assert.equal(outFrames[outFrames.length - 1].opacity, 0, 'and ends invisible');
  assert.equal(RAF.size, 0, 'no frame left scheduled');

  // The @media block is the REINFORCEMENT, and it must not itself reintroduce
  // a clock over the frames JS writes.
  assert.match(cssCode(POPOVER_CSS), /@media \(prefers-reduced-motion: reduce\)[\s\S]*?#pop\s*\{[^}]*transition:\s*none/,
    '11-popover.css still carries the reduced-motion reinforcement');
});

/* ═══════════════════════════════════════════════════════════════════════════
   9 · DAMPING
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.8-9 · CRITICAL never overshoots, and MOMENTUM has zero call sites', async () => {
  const env = installDom();
  const { materializeIn, materializeOut, DAMPING } = await mod();
  const el = makeSurface(env);

  const inRun = runTravel(materializeIn, el, { damping: DAMPING.CRITICAL });
  const bounds = expectedAt(1);
  const floor = expectedAt(0);
  for (const f of inRun.frames) {
    for (const ch of CHANNELS) {
      assert.ok(f[ch] <= bounds[ch] + 1e-9, `${ch} never passes rest (${f[ch]} > ${bounds[ch]})`);
      assert.ok(f[ch] >= floor[ch] - 1e-9, `${ch} never dips below the source (${f[ch]} < ${floor[ch]})`);
    }
    assert.ok(f.u <= 1 + 1e-9 && f.u >= -1e-9, 'the path position itself never leaves [0,1]');
  }
  const outRun = runTravel(materializeOut, el, { damping: DAMPING.CRITICAL });
  for (const f of outRun.frames) {
    for (const ch of CHANNELS) {
      assert.ok(f[ch] <= bounds[ch] + 1e-9 && f[ch] >= floor[ch] - 1e-9, `${ch} stays inside the path on the way out`);
    }
  }

  // Default damping IS critical: a caller who names nothing gets the damped
  // surface, so "ordinary menus and palettes remain critically damped" is the
  // default rather than a discipline.
  assert.equal(runTravel(materializeIn, makeSurface(installDom())).handle.damping, DAMPING.CRITICAL,
    'CRITICAL is the default, not an opt-in');

  // MOMENTUM is exported and UNUSED — deliberately. Reserved for a genuinely
  // momentum-driven gesture, of which the product has none today.
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(js|mjs)$/.test(e.name)) files.push(p);
    }
  };
  walk(R('renderer', 'social'));
  const callers = files.filter((p) => {
    if (p.endsWith(path.join('components', 'materialize.js'))) return false;
    return /DAMPING\.MOMENTUM|['"]momentum['"]/.test(fs.readFileSync(p, 'utf8'));
  });
  assert.deepEqual(callers, [], 'DAMPING.MOMENTUM has zero call sites in renderer/social');
});

/* ═══════════════════════════════════════════════════════════════════════════
   9b · U-LC1 (Liquid Command) — DAMPING.SETTLE, the palette-open exception
   director ruling, 2026-08-24: APPLE-MOTION-SPEC.md §1.1 ("pill first paints
   ~2% oversized… ONE underdamped oscillation… settled by ~200-275ms") is an
   owner-approved, narrowly-licensed exception to §8.8's "menus stay
   critically damped" default — licensed for exactly one call site (the
   palette's OPEN travel, app.js's TRANSIENT_SURFACES; pinned in
   tests/u59-transient-family.test.js U5.9-12). This section proves the CURVE
   ITSELF behaves as specced, independent of which surface calls it.
   ═══════════════════════════════════════════════════════════════════════════ */

// 2026-09-25 optimize-16 w1a: DESIGN-1.6 §3.1 gives every opening spring
// bounce 0 and §3.2 opens the palette on SMOOTH. SETTLE therefore no longer
// overshoots; it selects the smooth spring (longer than a menu's snappy one).
test('U-LC1 · SETTLE rides the smooth spring: no overshoot, longer than CRITICAL, lands exactly at rest', async () => {
  const env = installDom();
  const { materializeIn, DAMPING } = await mod();
  const el = makeSurface(env);
  const { frames, handle } = runTravel(materializeIn, el, { damping: DAMPING.SETTLE });
  assert.ok(frames.length >= 4, `a travel is more than a state change (got ${frames.length} frames)`);
  assert.equal(handle.durationMs, 280, 'the palette opens on --dur-slow');

  const critical = runTravel(materializeIn, makeSurface(installDom()), { damping: DAMPING.CRITICAL });
  assert.equal(critical.handle.durationMs, 120, 'a menu opens on --dur-fast');

  const rest = expectedAt(1);
  for (const f of frames) {
    for (const ch of ['scale', 'opacity', 'blur', 'refract', 'shadow']) {
      assert.ok(f[ch] <= rest[ch] + 1e-9, `${ch} never passes rest (${f[ch]} > ${rest[ch]})`);
    }
  }
  const scales = frames.map((f) => f.scale);
  for (let i = 1; i < scales.length; i++) assert.ok(scales[i] >= scales[i - 1] - 1e-12, 'scale is monotone');
  assert.ok(near(scales[scales.length - 1], rest.scale, 1e-9), 'the travel settles at exactly rest');
});

// 2026-09-25 optimize-16 w1a: Reduce Motion is a fade at rest optics
// (DESIGN-1.6 §3.4) for every damping, SETTLE included.
test('U-LC1 · SETTLE under reduced motion is the same rest-optics fade as CRITICAL', async () => {
  const env = installDom({ reducedMotion: true });
  const { materializeIn, DAMPING, isTraveling } = await mod();
  const el = makeSurface(env);

  const frames = [];
  materializeIn(el, null, { damping: DAMPING.SETTLE, onFrame: (f) => frames.push(f) });
  for (let i = 0; i < 30 && RAF.size; i++) tick(16);
  assert.ok(frames.length >= 2, 'a fade, not a cut');
  for (const f of frames) assert.equal(f.scale, expectedAt(1).scale, 'no scale and no overshoot on any frame');
  assert.equal(frames[frames.length - 1].u, 1, 'it lands on the settled state');
  assert.equal(RAF.size, 0, 'nothing left scheduled');
  assert.equal(isTraveling(el), false, 'nothing is in flight');
});

test('U-LC1 · interrupting SETTLE mid-oscillation continues from the visible state, no jump', async () => {
  const env = installDom();
  const { materializeIn, materializeOut, interrupt, DAMPING } = await mod();
  const el = makeSurface(env);

  const inFrames = [];
  materializeIn(el, null, { damping: DAMPING.SETTLE, onFrame: (f) => inFrames.push(f) });
  // Step partway through the open travel — into the oscillation, not before
  // it and not after it has fully settled.
  for (let i = 0; i < 6 && RAF.size; i++) tick(16);
  assert.ok(inFrames.length >= 2, 'the open travel is genuinely mid-flight');
  const lastInFrame = inFrames[inFrames.length - 1];

  const parked = interrupt(el);
  assert.ok(parked, 'interrupt() reports a parked frame for a travel that was running');
  assert.ok(near(parked.u, lastInFrame.u, 1e-6), 'interrupt() reports the EXACT u the last frame left it at — no snap to a logical endpoint');
  assert.ok(near(parked.scale, lastInFrame.scale, 1e-6), 'and the exact scale — this is the "no jump" guarantee §8.7 asks for');

  // A reversal (Escape / click-off arriving mid-oscillation) must start
  // EXACTLY where the interrupted arrival was, not from u=1 (the logical
  // "fully open" endpoint) and not from u=0 (a hard reset).
  const outFrames = [];
  materializeOut(el, null, { damping: DAMPING.CRITICAL, onFrame: (f) => outFrames.push(f) });
  assert.ok(near(outFrames[0].u, lastInFrame.u, 1e-6), 'the reversal\'s first frame is exactly the interrupted u — the continuity §8.7 requires');
  assert.ok(near(outFrames[0].scale, lastInFrame.scale, 1e-6), 'and exactly the interrupted scale — visually, nothing jumped');
});

/* ═══════════════════════════════════════════════════════════════════════════
   10 · U5.8 — PRESS BEGINS BEFORE ACTIVATION
   ═══════════════════════════════════════════════════════════════════════════ */

function fire(type, event) {
  for (const l of LISTENERS) if (l.type === type) l.fn(event);
}

test('U5.8-10 · compression is applied on pointer-down, before click, and released after', async () => {
  const env = installDom();
  const m = await mod();
  const btn = makeNode('button', { 'data-action': 'run' });
  env.body.appendChild(btn);

  assert.equal(m.initPressResponse(), true, 'the press pair boots');
  assert.equal(m.initPressResponse(), false, 'and is idempotent — one pointerdown, one keydown');
  assert.equal(LISTENERS.filter((l) => l.type === 'pointerdown').length, 1, 'exactly one delegated pointerdown');
  assert.equal(LISTENERS.filter((l) => l.type === 'keydown').length, 1, 'exactly one delegated keydown');

  const down = LISTENERS.find((l) => l.type === 'pointerdown');
  assert.equal(down.opt.capture, true, 'bound in CAPTURE phase, ahead of every host dispatcher');
  assert.equal(down.opt.passive, true, 'and PASSIVE — a press may never block a scroll');

  // THE ORDERING CLAIM. A click handler bound after ours must already see the
  // compression when it runs.
  let seenAtClick = null;
  env.doc.addEventListener('click', () => { seenAtClick = btn.getAttribute('data-pressing'); });
  fire('pointerdown', { target: btn, button: 0 });
  assert.equal(btn.getAttribute('data-pressing'), '1', 'compression lands on pointer-down');
  fire('click', { target: btn });
  assert.equal(seenAtClick, '1', 'and it was already there when click ran');

  fire('pointerup', { target: btn });
  assert.equal(btn.getAttribute('data-pressing'), '0', 'release moves to the returning state');

  // KEYBOARD. Enter and Space compress on key-DOWN, which `:active` cannot do.
  m.resetPressState();
  fire('keydown', { key: 'Enter', target: btn });
  assert.equal(btn.getAttribute('data-pressing'), '1', 'Enter compresses on key-down');
  fire('keyup', { key: 'Enter', target: btn });
  assert.equal(btn.getAttribute('data-pressing'), '0', 'and releases on key-up');

  m.resetPressState();
  fire('keydown', { key: ' ', target: btn });
  assert.equal(btn.getAttribute('data-pressing'), '1', 'Space compresses on key-down');
  m.resetPressState();

  // A key that is not an activation key is not a press.
  fire('keydown', { key: 'a', target: btn });
  assert.equal(btn.getAttribute('data-pressing'), null, 'an ordinary key is not a press');

  // A disabled control never compresses — feedback would be a lie about what
  // is about to happen.
  const dead = makeNode('button', { 'data-action': 'x', 'aria-disabled': 'true' });
  env.body.appendChild(dead);
  fire('pointerdown', { target: dead, button: 0 });
  assert.equal(dead.getAttribute('data-pressing'), null, 'an aria-disabled control does not compress');

  // Structure is excluded: §1.1 forbids Compression from bouncing a container.
  const card = makeNode('div', { class: 'scard' });
  env.body.appendChild(card);
  fire('pointerdown', { target: card, button: 0 });
  assert.equal(card.getAttribute('data-pressing'), null, 'a card is not a pressable control');
});

test('U5.8-10b · the CSS resolves the press through 26-press-family.css tokens, never new numbers', () => {
  const css = cssCode(SHELL_MOTION_CSS);
  assert.match(css, /\[data-pressing="1"\][\s\S]*?transform:\s*scale\(var\(--scale-press/,
    'the held state rides --scale-press');
  assert.match(css, /\[data-pressing="1"\][\s\S]*?transition:\s*transform var\(--dur-micro\)/,
    'the held state rides --dur-micro (1.9 F3: press down)');
  assert.match(css, /\[data-pressing="0"\]:not\(:active\)\s*\{[^}]*transition:\s*transform var\(--dur-slow\) var\(--spring-press\)/,
    'the release rides --dur-slow / --spring-press (1.9 F3: the press return)');
  // Ordering matters: the held rung must WIN over the release rung at equal
  // specificity, which it does only by coming later in the file.
  assert.ok(css.indexOf('[data-pressing="0"]') < css.indexOf('[data-pressing="1"]'),
    'the held rung is declared after the release rung so it wins while it is set');
  // No scale literal — the family's tokens or nothing.
  const block = css.slice(css.indexOf('[data-pressing="0"]'));
  assert.equal(/scale\(\s*0?\.\d+\s*\)/.test(block), false, 'no hardcoded press depth');
});

/* ═══════════════════════════════════════════════════════════════════════════
   11 · TOKEN PURITY
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-11 · no raw duration or easing literals in the new file or the touched CSS', () => {
  const jsSrc = code(MATERIALIZE_SRC);
  assert.equal(/cubic-bezier\s*\(/.test(jsSrc), false, 'no cubic-bezier literal in materialize.js');
  // A duration in JS would be a bare number handed to setTimeout or compared
  // against a clock. Every one of this module's durations comes from readDurMs.
  assert.equal(/setTimeout\([^,]+,\s*\d+\s*\)/.test(jsSrc), false, 'no literal setTimeout delay');
  assert.ok(/readDurMs\(\s*el\s*,\s*'--dur-slow'\s*\)/.test(jsSrc), 'the release delay is the --dur-slow speed (1.9 F3)');
  // 1.9 F3: arrivals, the close and the Reduce Motion fade all read one of
  // the five speeds (--dur-fast for menus, closes and fades, --dur-slow for
  // the palette and sheets); no spring duration token exists.
  assert.ok(/'--dur-fast'/.test(jsSrc) && /'--dur-slow'/.test(jsSrc)
    && !/--spring-\w+-dur|--dur-overlay-close|--dur-rm-fade/.test(jsSrc),
    'the travel durations are the five speeds');
  assert.equal(/\b\d+ms\b/.test(jsSrc), false, 'no ms literal anywhere in the code');

  // 25-shell-motion.css is scoped to the U5.8 BLOCK. Its two pre-existing
  // C2/C3 rules carry a `2.4s` pulse and a keyword easing that predate this
  // unit by a wave; asserting over the whole file would be this unit claiming
  // authorship of someone else's numbers.
  const u58Block = cssCode(SHELL_MOTION_CSS).slice(cssCode(SHELL_MOTION_CSS).indexOf('[data-pressing="0"]'));
  assert.ok(u58Block.length > 0, 'the U5.8 press block exists');

  for (const [name, css] of [['11-popover.css', cssCode(POPOVER_CSS)], ['25-shell-motion.css (U5.8 block)', u58Block], ['10-command-palette.css', cssCode(PALETTE_CSS)]]) {
    const body = css;
    assert.equal(/cubic-bezier\s*\(/.test(body), false, `${name}: no raw cubic-bezier`);
    const durs = body.match(/(?:transition|animation)[^;}]*/g) || [];
    for (const d of durs) {
      assert.equal(/\b\d*\.?\d+m?s\b/.test(d), false, `${name}: no raw duration in "${d.trim()}"`);
      assert.equal(/\b(?:ease-in-out|ease-in|ease-out|linear)\b/.test(d), false,
        `${name}: no raw easing keyword in "${d.trim()}"`);
    }
  }

  // The palette's material rule is still geometry-only (owner ruling 2026-08-20
  // item 7): this unit added nothing to it.
  const pal = cssCode(PALETTE_CSS);
  const dlg = pal.slice(pal.indexOf('.pal-dialog {'), pal.indexOf('.pal-search-row'));
  for (const prop of ['background', 'border', 'box-shadow', 'backdrop-filter', 'border-radius']) {
    assert.equal(new RegExp(`(^|[\\s;{])${prop}\\s*:`).test(dlg), false,
      `.pal-dialog declares no ${prop} — the transient plane in 96-glass.css owns it`);
  }
  assert.equal(/\.pal-dialog[^{]*\{[^}]*animation/.test(pal), false,
    '.pal-dialog has no entrance keyframe — U5.9 wires it to materialize.js');
});

/* ═══════════════════════════════════════════════════════════════════════════
   12 + 13 · THE UNTOUCHED FILES
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-12 · the shared focus contract this unit rides on is still wired', () => {
  // 2026-09-24 optimize-16 U27: this was a sha256 pin on
  // core/overlay-modality.js, components/dialog-focus.js and
  // tests/u34-overlay-modality.test.js, re-pinned at least six times (each
  // with a paragraph explaining why the edit was fine) and never red for a real
  // regression. The contract is now asserted by behaviour instead:
  //   · the covering-overlay roster + engine API — u59 U5.9-3
  //   · dialog-focus's Tab trap and stop filter — u59 U5.9-3a
  //   · overlay-modality's own trap / focus restore — u34 F-38a..c
  // What THIS unit depends on is that materialize.js never takes over focus:
  // the trap stays with the focus engines, not the motion engine.
  const mat = code(read('renderer', 'social', 'components', 'materialize.js'));
  assert.equal(/\.focus\(|installDialogFocusTrap|registerCoveringOverlay|preventDefault/.test(mat), false,
    'materialize.js moves pixels only — focus entry and the Tab trap stay with the focus engines');
  // Its keyboard listener is the press response (Enter/Space compress), and it
  // is passive — it can never swallow a Tab the trap needs to see.
  for (const m of mat.matchAll(/addEventListener\('keydown',[\s\S]*?\}, (\{[^}]*\})\);/g)) {
    assert.match(m[1], /passive: true/, 'every keydown listener in materialize.js is passive');
  }
});

test('U5.7-13 · the neighbouring engines’ tests still exist, still load their engine, and have not lost cases', () => {
  // 2026-09-24 optimize-16 U27: this was a whole-file sha256 pin on three TEST
  // files (u34-overlay-modality, command-palette, dropdown-engine), refreshed on
  // every legitimate edit to them. The invariant it stood for — "nobody quietly
  // weakens the neighbours' guards" — is asserted as: each file still imports
  // the engine it guards, and its case count has not fallen below the floor.
  // Floors are `>=` ratchets: adding cases passes; deleting one is a deliberate
  // edit here, with the reason in the commit.
  const NEIGHBOURS = [
    ['u34-overlay-modality.test.js', 'core/overlay-modality.js', 29],
    ['command-palette.test.js', 'components/command-palette.js', 33],
    ['dropdown-engine.test.js', 'components/dropdown.js', 32],
  ];
  for (const [file, engine, floor] of NEIGHBOURS) {
    const src = read('tests', file);
    assert.ok(src.includes(engine), `tests/${file} still loads ${engine}`);
    const cases = (src.match(/^\s*test\(/gm) || []).length;
    assert.ok(cases >= floor, `tests/${file} has ${cases} cases (floor ${floor}) — a guard was removed`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   THE POPOVER PATH — what this unit actually WIRED
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.7-14 · the popover path is wired to materialize, and its old fade is gone', () => {
  const pop = code(read('renderer', 'social', 'components', 'popover.js'));
  assert.ok(/materializeIn\(/.test(pop), 'openPopover materializes in');
  assert.ok(/materializeOut\(/.test(pop), 'closePopover materializes out');
  assert.equal(/HIDE_MS/.test(pop), false, 'the hand-rolled 130ms fade-out clock is gone');
  assert.equal(/_hideTimer/.test(pop), false, 'and so is its timer');
  // The anchor is REUSED, not recomputed: positionPopover is still the only
  // place that derives the beak geometry.
  assert.equal((pop.match(/setProperty\('--beak-pos'/g) || []).length, 1,
    'exactly one writer of --beak-pos — materialize.js reads it, it does not restate it');

  // The reduced-motion @media block is EXCLUDED: its `transition: none` is the
  // reinforcement, not a clock. What must be absent is a live transition on the
  // base rule.
  const css = cssCode(POPOVER_CSS).replace(/@media \(prefers-reduced-motion[\s\S]*?\n\}/, '');
  assert.equal(/#pop\s*\{[^}]*transition:/.test(css), false,
    '#pop declares no transition — a CSS clock over JS-written frames is two clocks for one surface');
  assert.equal(/translateY/.test(css), false, 'the 3px opacity-plus-nudge entrance is gone');
  assert.match(css, /#pop\.on\s*\{\s*opacity:\s*1;\s*\}/, '`.on` is now the resting state only');
});
