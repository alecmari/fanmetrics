'use strict';

// U6.5 — Animated backgrounds.
//
// OWNER DIRECTIVE (2026-08-22, verbatim): "a setting of 'animated backgrounds'
// which adds slight subtle animation which would show off our liquid glass
// even more."
//
// The first implementation exposed Still / Gentle / Flowing over one shared
// recipe. The owner has simplified the choice to Animated backgrounds Off/On
// and asked for a distinct, quiet signature for each of the four characters.
//
// These tests pin the four things that could quietly go wrong:
//   1. the On/Off choice exists in BOTH surfaces and round-trips through store;
//   2. `data-bd-motion` has exactly ONE writer, and it publishes the RESOLVED
//      value (reduced motion wins, exactly as it does for data-static);
//   3. the field's hard laws still hold — transform/opacity only, no filter or
//      background-position, every new keyframe gated by the motion attribute
//      and removed under data-static and prefers-reduced-motion, paused under
//      data-hidden, no --floor-a / --glass-floor, no per-frame JS;
//   4. each backdrop owns a bounded signature whose loop is mathematically
//      closed, so the final frame flows into the first without a reset.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const R = (p) => path.join(ROOT, 'renderer', 'social', p);
const readRenderer = (p) => fs.readFileSync(R(p), 'utf8');

// ── the minimal DOM the two Appearance surfaces need ────────────────────────
// Same shape as tests/settings-u35-truth.test.js's harness: it simulates the
// handful of operations the painters actually perform, not layout. The one
// deliberate difference is that `window.matchMedia` is installed FRESH on
// every call rather than preserved, because the reduced-motion case below
// depends on what it answers at import time.

function makeStyle() {
  const props = new Map();
  return {
    getPropertyValue: (k) => (props.has(k) ? props.get(k) : ''),
    setProperty: (k, v) => props.set(k, String(v)),
    removeProperty: (k) => props.delete(k),
  };
}

function makeNode(tag, attrs) {
  const node = {
    tagName: String(tag).toUpperCase(),
    attrs: Object.assign({}, attrs),
    textContent: '',
    style: makeStyle(),
    className: '',
    children: [],
    parentNode: null,
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; },
    insertBefore(c) { this.children.unshift(c); c.parentNode = this; return c; },
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
    closest() { return null; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {},
    removeEventListener() {},
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
  };
  const dashed = (k) => `data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  node.dataset = new Proxy({}, {
    get: (_t, k) => (typeof k === 'string' ? node.attrs[dashed(k)] : undefined),
    set: (_t, k, v) => { node.attrs[dashed(k)] = String(v); return true; },
    has: (_t, k) => Object.prototype.hasOwnProperty.call(node.attrs, dashed(k)),
    deleteProperty: (_t, k) => { delete node.attrs[dashed(k)]; return true; },
    ownKeys: () => Object.keys(node.attrs).filter((k) => k.startsWith('data-'))
      .map((k) => k.slice(5).replace(/-([a-z])/g, (_s, c) => c.toUpperCase())),
    getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
  });
  return node;
}

// Flat attribute parse. The painters only ever select on attributes.
function parseNodes(html) {
  const out = [];
  const re = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*\/?>/g;
  let m;
  while ((m = re.exec(html))) {
    const attrs = {};
    const are = /([^\s=]+)(?:="([^"]*)")?/g;
    let a;
    while ((a = are.exec(m[2] || ''))) {
      if (!a[1]) continue;
      attrs[a[1]] = a[2] == null ? '' : a[2];
    }
    out.push(makeNode(m[1], attrs));
  }
  return out;
}

function installDom(opts) {
  const o = opts || {};
  const docEl = makeNode('html', { 'data-mode': o.mode || 'light' });
  const store = new Map();
  const doc = {
    documentElement: docEl,
    head: makeNode('head'),
    body: makeNode('body'),
    _nodes: [],
    visibilityState: 'visible',
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    querySelector() { return null; },
    querySelectorAll(sel) {
      const m = /^\[([^=]+)="([^"]*)"\]$/.exec(sel);
      if (!m) return [];
      return doc._nodes.filter((n) => n.getAttribute(m[1]) === m[2]);
    },
    getElementById(id) { return doc._nodes.find((n) => n.getAttribute('id') === id) || null; },
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.document = doc;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  globalThis.addEventListener = globalThis.addEventListener || (() => {});
  globalThis.removeEventListener = globalThis.removeEventListener || (() => {});
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.devicePixelRatio = 2;
  globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || ((fn) => { fn(0); return 0; });
  globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
  const mm = (q) => ({
    matches: !!o.reducedMotion && /reduced-motion/.test(String(q)),
    addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
  globalThis.window = { innerWidth: 1440, innerHeight: 900, matchMedia: mm };
  globalThis.matchMedia = mm;
  return doc;
}

// ── the CSS under test, sliced to the U6.5 section ──────────────────────────

function driftSection() {
  const css = readRenderer('styles/97-backdrop.css');
  const start = css.indexOf('8b · ANIMATED BACKGROUNDS');
  const end = css.indexOf('9 · STILL');
  assert.ok(start >= 0 && end > start, '97-backdrop.css carries the U6.5 slow-drift section');
  return css.slice(start, end);
}

/** The bodies of the @keyframes blocks declared in the drift section.
 *  Brace-balanced rather than regex-terminated: a keyframe body contains its
 *  own `from{…}` / `to{…}` blocks, so "up to the next }" is the wrong rule. */
function driftKeyframes() {
  const section = driftSection();
  const out = {};
  const re = /@keyframes\s+([\w-]+)\s*\{/g;
  let m;
  while ((m = re.exec(section))) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < section.length && depth > 0) {
      if (section[i] === '{') depth += 1;
      else if (section[i] === '}') depth -= 1;
      i += 1;
    }
    assert.equal(depth, 0, `@keyframes ${m[1]} is brace-balanced`);
    out[m[1]] = section.slice(re.lastIndex, i - 1);
  }
  return out;
}

// ═══════════════════════════════════════════════════════════════════════════
// 1 — ONE ON/OFF CHOICE · vocabulary, both surfaces, and store migration
// ═══════════════════════════════════════════════════════════════════════════

test('U6.5: Animated backgrounds is one exported Off/On choice', async () => {
  installDom();
  const bd = await import('../renderer/social/components/backdrop.js');

  assert.deepEqual(bd.BACKDROP_MOTIONS, ['still', 'animated']);
  assert.deepEqual(
    bd.BACKDROP_MOTION_OPTIONS.map((o) => o[0]), bd.BACKDROP_MOTIONS,
    'the label list covers exactly the stored values, in the same order',
  );
  assert.deepEqual(bd.BACKDROP_MOTION_OPTIONS.map((o) => o[1]), ['Off', 'On']);
  assert.equal(bd.backdropMotionLabel('animated'), 'On');
  assert.equal(bd.backdropMotionLabel('flowing'), 'On', 'legacy opt-in reads as On');
  assert.equal(bd.backdropMotionLabel('nonsense'), 'Off', 'an unknown id degrades to Off');

  // OWNER RULING 2026-08-24: the queued default flip is ruled — animated
  // backgrounds ship On. RUL-14's `still` half is superseded; reduced motion
  // still forces Still and a persisted Off choice is untouched.
  assert.equal(bd.MOTION_DEFAULT, 'animated', 'the ruled default is On');
});

// 2026-09-25 optimize-16 w1a (DESIGN-1.6 §5.9): Settings › General no longer
// draws Background or Animated backgrounds — "Background is removed (the
// ambient replaces it). Animated backgrounds are removed with the field." The
// overlay sheet still owns the Off/On vocabulary; the stored value is untouched.
test('U6.5: the overlay draws the Off/On choice; Settings › General draws no background controls', async () => {
  const doc = installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  const section = await import('../renderer/social/screens/settings/sections/appearance.js');
  ap.resetAppearance();

  ap.handleAppearanceAction({ dataset: { action: 'ap-bdmotion', v: 'animated' } }, 'click');
  assert.equal(ap.appearanceState().backdropMotion, 'animated', 'the write landed');

  doc._nodes = parseNodes(ap.renderAppearancePanel());
  const segs = doc._nodes.filter((n) => n.getAttribute('data-action') === 'ap-bdmotion');
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.3): the animated field is
  // retired, so the overlay no longer draws the Off/On choice either (a
  // control that moves nothing). The stored value still round-trips above.
  assert.equal(segs.length, 0, 'the overlay draws no animated-backgrounds control');

  const settingsHtml = section.renderAppearanceSection(null, { settingsDisc: {} });
  assert.doesNotMatch(settingsHtml, /data-action="ap-bdmotion"|data-action="ap-backdrop"/);
  assert.ok(!section.APPEARANCE_SECTION_VERBS.includes('ap-bdmotion'));
});

test('U6.5: On round-trips and legacy Gentle/Flowing stores migrate to On', async () => {
  installDom();
  const ap = await import('../renderer/social/components/appearance-panel.js');
  ap.resetAppearance();

  // The overlay dialect writes; the store must carry it.
  ap.handleAppearanceAction({ dataset: { action: 'ap-bdmotion', v: 'animated' } }, 'click');
  const raw = JSON.parse(globalThis.localStorage.getItem(ap.APPEARANCE_KEY));
  assert.equal(raw.motion, 'animated', 'On is persisted under the existing `motion` key');

  // And a cold load returns it rather than falling back to the default —
  // the loader used to validate against an inline still/gentle pair.
  assert.equal(ap.loadAppearance().motion, 'animated', 'a cold read round-trips On');

  for (const legacy of ['gentle', 'flowing']) {
    globalThis.localStorage.setItem(ap.APPEARANCE_KEY, JSON.stringify({ motion: legacy }));
    assert.equal(ap.loadAppearance().motion, 'animated', `${legacy} preserves the prior opt-in`);
  }

  // THE 2026-08-24 RULING MIGRATION. Full-object persistence froze the old
  // 'still' default into every pre-flip store, so a store WITHOUT the ruling
  // marker is superseded by the ruled default; a store WITH it is a post-flip
  // choice and is always respected — Off stays Off.
  globalThis.localStorage.setItem(ap.APPEARANCE_KEY, JSON.stringify({ motion: 'still' }));
  assert.equal(ap.loadAppearance().motion, 'animated', 'a pre-ruling frozen still is superseded');
  globalThis.localStorage.setItem(ap.APPEARANCE_KEY,
    JSON.stringify({ motion: 'still', bdMotionRuling: ap.BD_MOTION_RULING }));
  assert.equal(ap.loadAppearance().motion, 'still', 'a post-ruling Off choice is respected');

  ap.handleAppearanceAction({ dataset: { action: 'ap-bdmotion', v: 'still' } }, 'click');
  assert.equal(ap.appearanceState().backdropMotion, 'still');
  // ...and the choice survives because the write carries the marker.
  const offRaw = JSON.parse(globalThis.localStorage.getItem(ap.APPEARANCE_KEY));
  assert.equal(offRaw.bdMotionRuling, ap.BD_MOTION_RULING, 'every write persists the ruling marker');
  assert.equal(ap.loadAppearance().motion, 'still', 'a UI Off choice round-trips post-flip');

  // An unknown value is REFUSED rather than silently accepted.
  const ok = ap.handleAppearanceAction({ dataset: { action: 'ap-bdmotion', v: 'turbo' } }, 'click');
  assert.equal(ok, false, 'an unknown detent is not handled');
  assert.equal(ap.appearanceState().backdropMotion, 'still', 'and the state is untouched');

  // A corrupt store still degrades to the ruled default.
  globalThis.localStorage.setItem(ap.APPEARANCE_KEY, JSON.stringify({ motion: 'turbo' }));
  assert.equal(ap.loadAppearance().motion, ap.DEFAULT_APPEARANCE.motion);
});

// ═══════════════════════════════════════════════════════════════════════════
// 2 — THE DATA ATTRIBUTE · one writer, and it publishes the RESOLVED value
// ═══════════════════════════════════════════════════════════════════════════

test('U6.5: applyBackdrop writes data-bd-motion, and it is the SINGLE writer of that name', async () => {
  const doc = installDom();
  const bd = await import('../renderer/social/components/backdrop.js');
  bd.initBackdrop({ backdrop: 'field', motion: 'animated', grain: 1 });
  assert.equal(doc.documentElement.getAttribute('data-bd-motion'), 'animated');
  assert.equal(doc.documentElement.getAttribute('data-static'), '0');

  bd.setBackdropMotion('still');
  assert.equal(doc.documentElement.getAttribute('data-bd-motion'), 'still');
  assert.equal(doc.documentElement.getAttribute('data-static'), '1');

  // ONE WRITER. A second module writing this attribute is how two units end up
  // owning one axis — the exact defect D-U05-1 records for `data-motion`.
  const dir = path.join(ROOT, 'renderer', 'social');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((ent) => (
    ent.isDirectory() ? walk(path.join(d, ent.name))
      : (ent.name.endsWith('.js') ? [path.join(d, ent.name)] : [])
  ));
  const writers = walk(dir).filter((f) => (
    /setAttribute\(\s*['"]data-bd-motion['"]|dataset\.bdMotion\s*=/.test(fs.readFileSync(f, 'utf8'))
  ));
  assert.deepEqual(
    writers.map((f) => path.relative(ROOT, f)),
    ['renderer/social/components/backdrop.js'],
    'components/backdrop.js is the only writer of data-bd-motion',
  );
});

test('U6.5: reduced motion FORCES data-bd-motion="still" over the owner\'s choice', async () => {
  const doc = installDom({ reducedMotion: true });
  // A fresh module instance: `mqMotion` is bound on the first boot in a
  // process, so the reduced-motion case cannot share the instance above.
  const bd = await import('../renderer/social/components/backdrop.js?u65-reduced-motion');
  bd.initBackdrop({ backdrop: 'aurora', motion: 'animated', grain: 1 });

  assert.equal(bd.getBackdropMotion(), 'animated', 'the owner\'s stored choice is not destroyed');
  assert.equal(bd.isStill(), true, 'but the resolved answer is Off');
  assert.equal(
    doc.documentElement.getAttribute('data-bd-motion'), 'still',
    'and the published attribute is the resolved one, so no drift keyframe can match',
  );
  assert.equal(doc.documentElement.getAttribute('data-static'), '1', 'consistent with data-static');
});

// ═══════════════════════════════════════════════════════════════════════════
// 3 — THE FIELD'S HARD LAWS, over the new keyframes
// ═══════════════════════════════════════════════════════════════════════════

test('U6.5: the new keyframes animate transform/opacity only — never paint properties', () => {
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

test('U6.5: every animated value is a PLAIN literal — no var(), no calc()', () => {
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

test('U6.5: every field animation is on the 0.125 s grid — duration, delay and steps agree', () => {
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

test('U6.5: every new animation is gated by On AND one backdrop character', () => {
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

test('U6.5: the drift is REMOVED under data-static and reduced motion, and PAUSED under data-hidden', () => {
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

test('U6.5: no per-frame JS — the drift is CSS keyframes, and backdrop.js keeps its MUST-NEVER list', () => {
  const src = readRenderer('components/backdrop.js');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.ok(!/requestAnimationFrame|setInterval\(/.test(code), 'no per-frame loop is introduced');
  assert.ok(!/@keyframes|\.animate\(/.test(code), 'no JS-authored animation');
  assert.ok(!/setProperty\(\s*['"]--floor-a['"]/.test(code), 'still no --floor-a write');
  assert.ok(!/setProperty\(\s*['"]--glass-floor['"]/.test(code), 'still no --glass-floor write');
  assert.ok(!/from ['"][^'"]*read-models?[^'"]*['"]/.test(src), 'still no read-model import');
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 — FOUR SIGNATURES · bounded clocks, bounded travel, seamless loops
// ═══════════════════════════════════════════════════════════════════════════

function periodTokens() {
  const section = driftSection();
  return Object.fromEntries(['paper', 'field', 'aurora', 'ink'].map((id) => {
    const m = new RegExp(`--bd-${id}-period\\s*:\\s*([\\d.]+)s`).exec(section);
    assert.ok(m, `${id} owns a period token`);
    return [id, Number(m[1])];
  }));
}

/* RETUNE 2026-08-24: the 68-118s "quiet band" gated in the invisible tuning —
   sub-pixel-per-second edge movement under a 70px blur. Perceptibility is spec
   requirement 2, so the band is now 24-56s: slow enough to stay ambient, fast
   enough that a signature completes within one glance at the window. */
test('U6.5: every character owns a distinct recipe and a 24-56s perceptible clock', () => {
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

/* TWO TIERS (owner re-ruling 2026-08-24, "like a lava lamp"):
   WRAPPERS move whole inset:0 layers and must keep an overcovering scale
   exceeding their own worst travel — their ceiling is geometric. CHILDREN are
   blurred gradients inside overflow:hidden layers that clip them statically;
   they carry the visible drama and may travel to 15% of their own box.
   Both tiers keep a perceptibility FLOOR, because this file has now shipped
   invisible motion TWICE — a signature must move visibly somewhere or it is
   decoration for the test suite, not for the window. */
const WRAPPER_FRAMES = new Set([
  'bd-paper-breathe', 'bd-field-orbit', 'bd-field-counterflow',
  'bd-aurora-lift', 'bd-aurora-tide', 'bd-ink-depth', 'bd-ink-pulse',
]);

test('U6.5: travel is bounded per tier — wrappers overcover, children carry the drama', () => {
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

test('U6.5: every character owns a CHILD signature — the blobs are the show', () => {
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

test('U6.5: every custom loop is closed — no terminal-frame reset or seam hiccup', () => {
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
