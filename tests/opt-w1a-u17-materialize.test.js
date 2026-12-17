'use strict';

// optimize-16 w1a · unit 1.7 (u17-motion) — components/materialize.js against
// DESIGN-1.6 §3.2 "Menus and popovers (materialise)" and "Press":
//
//   · open on --dur-fast (palette and sheets on --dur-slow, by option; 1.9 F3);
//   · scale .92 → 1 about the source anchor;
//   · layers fade over the FIRST 40% of the arrival;
//   · displacement and blur ramp from 0 to rest;
//   · close is opacity-led and 150ms: the layers are gone by 60% of it while
//     the geometry is still contracting;
//   · interruptible: opacity AND geometry continue from what is visible;
//   · press: buttons and glass capsule items only — never sidebar rows,
//     segmented controls, menu rows, table rows or bare [data-action] cards;
//     glass capsules get a contact-glow centre.

const test = require('node:test');
const assert = require('node:assert/strict');

let CLOCK = 0;
let RAF = new Map();
let RAF_ID = 0;
let LISTENERS = [];

const SHEET = {
  '--g-blur': '20px',
  '--g-refract': '1.9',
  // 1.9 F3: the five speeds (Standard). A menu opens and closes on
  // --dur-fast; the palette and sheets arrive on --dur-slow; the Reduce
  // Motion fade is --dur-fast; the press returns over --dur-slow.
  '--dur-micro': '90ms',
  '--dur-fast': '120ms',
  '--dur': '180ms',
  '--dur-slow': '280ms',
  '--dur-chart': '600ms',
};

function tick(dt) {
  CLOCK += dt;
  const due = [...RAF.values()];
  RAF = new Map();
  for (const fn of due) fn(CLOCK);
}

function makeNode(tag, attrs = {}, classes = []) {
  const props = new Map();
  const style = {
    setProperty(k, v) { props.set(k, String(v)); },
    getPropertyValue(k) { return props.has(k) ? props.get(k) : ''; },
    removeProperty(k) { props.delete(k); },
    props,
  };
  for (const k of ['transform', 'transformOrigin', 'opacity']) {
    Object.defineProperty(style, k, { get: () => props.get(k) || '', set: (v) => props.set(k, String(v)) });
  }
  const cls = new Set(classes);
  const node = {
    tagName: tag.toUpperCase(),
    attrs: { ...attrs },
    style,
    parentNode: null,
    disabled: false,
    _box: { left: 300, top: 200, width: 280, height: 160 },
    classList: { contains: (c) => cls.has(c), add: (c) => cls.add(c), remove: (c) => cls.delete(c) },
    getAttribute(k) {
      if (k === 'class') return cls.size ? [...cls].join(' ') : null;
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    removeAttribute(k) { delete this.attrs[k]; },
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k); },
    getBoundingClientRect() { const b = this._box; return { ...b, right: b.left + b.width, bottom: b.top + b.height }; },
    get offsetWidth() { return this._box.width; },
    get offsetHeight() { return this._box.height; },
    matches(sel) { return sel.split(',').some((s) => matchSimple(this, s.trim())); },
    closest(sel) {
      for (let n = this; n; n = n.parentNode) if (n.matches && n.matches(sel)) return n;
      return null;
    },
    appendChild(c) { c.parentNode = this; return c; },
  };
  node._cls = cls;
  return node;
}

// tag, #id, .class, [attr], [attr="v"] — enough for materialize's selectors.
function matchSimple(node, s) {
  const m = /^([a-zA-Z][\w-]*)?(#[\w-]+)?((?:\.[\w-]+|\[[^\]]+\])*)$/.exec(s);
  if (!m) return false;
  if (m[1] && node.tagName !== m[1].toUpperCase()) return false;
  if (m[2] && node.attrs.id !== m[2].slice(1)) return false;
  for (const p of (m[3] || '').matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    if (p[1] && !node._cls.has(p[1])) return false;
    if (p[2]) {
      const have = node.getAttribute(p[2]);
      if (have == null) return false;
      if (p[3] !== undefined && have !== p[3]) return false;
    }
  }
  return true;
}

function installDom({ reduced = false, motion = 'standard' } = {}) {
  CLOCK = 0; RAF = new Map(); RAF_ID = 0; LISTENERS = [];
  const root = makeNode('html', { 'data-motion': motion });
  root.dataset = { motion };
  const body = makeNode('body');
  globalThis.document = {
    documentElement: root,
    body,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn, opt) { LISTENERS.push({ type, fn, opt }); },
    removeEventListener() {},
  };
  globalThis.getComputedStyle = (n) => ({
    getPropertyValue: (k) => {
      const inline = n && n.style ? n.style.getPropertyValue(k) : '';
      return inline !== '' ? inline : (SHEET[k] || '');
    },
    pointerEvents: 'auto',
  });
  globalThis.performance = { now: () => CLOCK };
  globalThis.requestAnimationFrame = (fn) => { const id = ++RAF_ID; RAF.set(id, fn); return id; };
  globalThis.cancelAnimationFrame = (id) => RAF.delete(id);
  globalThis.matchMedia = (q) => ({ matches: reduced && /reduced-motion/.test(q) });
  return { root, body };
}

const surface = () => {
  const s = makeNode('div', { 'data-beak': 'up' }, ['pop', 'lg', 'lg--overlay']);
  s.style.setProperty('--beak-pos', '46px');
  return s;
};
const mod = () => import('../renderer/social/components/materialize.js');

function run(fn, el, opts = {}, steps = 400) {
  const frames = [];
  const h = fn(el, null, { ...opts, onFrame: (f) => frames.push({ ...f, t: CLOCK }) });
  for (let i = 0; i < steps && RAF.size; i++) tick(4);
  return { h, frames };
}

test('u17 · a menu opens on --dur-fast; the palette and a sheet on --dur-slow (1.9 F3)', async () => {
  const { materializeIn, DAMPING } = await mod();
  installDom();
  assert.equal(run(materializeIn, surface()).h.durationMs, 120, 'menus and popovers: --dur-fast');
  installDom();
  assert.equal(run(materializeIn, surface(), { damping: DAMPING.SETTLE }).h.durationMs, 280, 'the palette: --dur-slow');
  installDom();
  assert.equal(run(materializeIn, surface(), { spring: 'sheet' }).h.durationMs, 280, 'sheets: --dur-slow');
  installDom({ motion: 'calm' });
  SHEET['--dur-fast'] = '96ms';
  try {
    assert.equal(run(materializeIn, surface()).h.durationMs, 96, 'the setting\'s scale (Calm ×0.8) reaches the travel');
  } finally { SHEET['--dur-fast'] = '120ms'; }
});

test('u17 · the arrival: scale .92 → 1, layers fade over the first 40%, optics ramp from 0', async () => {
  const { materializeIn } = await mod();
  installDom();
  const { frames } = run(materializeIn, surface());
  const first = frames[0];
  const last = frames[frames.length - 1];
  assert.equal(first.scale, 0.92);
  assert.equal(first.blur, 0, 'blur starts at 0');
  assert.equal(first.refract, 0, 'displacement starts at 0');
  assert.equal(first.opacity, 0);
  assert.equal(last.scale, 1);
  assert.equal(last.blur, 20, 'blur lands on rest');
  assert.ok(Math.abs(last.refract - 1.9) < 1e-9, 'displacement lands on rest');
  // Opacity is complete by 40% of the travel (48ms of 120ms, --dur-fast)
  // while geometry is still moving.
  const at40 = frames.filter((f) => f.t >= 0.4 * 120 && f.t < 120);
  assert.ok(at40.length > 3, 'frames exist after 40%');
  for (const f of at40) assert.equal(f.opacity, 1, `opacity is 1 at ${f.t}ms`);
  const early = frames.find((f) => f.t > 0 && f.t < 0.4 * 120);
  assert.ok(early.opacity > 0 && early.opacity < 1, 'and mid-fade before it');
  assert.ok(at40[0].scale < 1, 'geometry is still travelling when the layers are fully in');
  // The travel is monotone and never overshoots (bounce 0).
  for (let i = 1; i < frames.length; i++) assert.ok(frames[i].scale >= frames[i - 1].scale - 1e-12);
  assert.ok(frames.every((f) => f.scale <= 1 + 1e-12));
});

test('u17 · the close is opacity-led and --dur-fast (120ms): layers gone by 60%, geometry still contracting', async () => {
  const { materializeIn, materializeOut } = await mod();
  installDom();
  const el = surface();
  run(materializeIn, el);
  const t0 = CLOCK;
  const { h, frames } = run(materializeOut, el);
  assert.equal(h.durationMs, 120);
  const at60 = frames.filter((f) => f.t - t0 >= 0.6 * 120 && f.t - t0 < 120);
  assert.ok(at60.length > 0);
  for (const f of at60) {
    assert.equal(f.opacity, 0, 'the layers are gone by 60% of the close');
    assert.ok(f.scale > 0.92, 'while the geometry is still on its way back');
  }
  const last = frames[frames.length - 1];
  assert.equal(last.u, 0);
  assert.equal(last.scale, 0.92, 'it ends at the source');
});

test('u17 · interruptible: a reversal mid-arrival continues from the visible scale AND opacity', async () => {
  const { materializeIn, materializeOut } = await mod();
  installDom();
  const el = surface();
  const inFrames = [];
  materializeIn(el, null, { onFrame: (f) => inFrames.push(f) });
  for (let i = 0; i < 6; i++) tick(4); // 24ms: layers mid-fade
  const lastIn = inFrames[inFrames.length - 1];
  assert.ok(lastIn.opacity > 0 && lastIn.opacity < 1, `interrupted mid-fade (${lastIn.opacity})`);
  const outFrames = [];
  materializeOut(el, null, { onFrame: (f) => outFrames.push(f) });
  assert.equal(outFrames[0].scale, lastIn.scale, 'no geometric jump');
  assert.equal(outFrames[0].opacity, lastIn.opacity, 'no opacity jump');
  for (let i = 0; i < 80 && RAF.size; i++) tick(4);
  for (let i = 1; i < outFrames.length; i++) assert.ok(outFrames[i].opacity <= outFrames[i - 1].opacity + 1e-12);
});

test('u17 · Instant: one state application, zero frames scheduled', async () => {
  const { materializeIn } = await mod();
  installDom({ motion: 'instant' });
  const frames = [];
  const h = materializeIn(surface(), null, { onFrame: (f) => frames.push(f) });
  assert.equal(h.mode, 'none');
  assert.equal(frames.length, 1);
  assert.equal(frames[0].u, 1);
  assert.equal(RAF.size, 0);
});

test('u17 · Reduce Motion: --dur-fast (120ms), opacity only, at rest optics; an interrupted fade continues', async () => {
  const { materializeIn, materializeOut } = await mod();
  installDom({ reduced: true });
  const el = surface();
  const frames = [];
  const h = materializeIn(el, null, { onFrame: (f) => frames.push(f) });
  assert.equal(h.mode, 'fade');
  assert.equal(h.durationMs, 120);
  for (let i = 0; i < 10; i++) tick(4); // 40ms of 120
  const mid = frames[frames.length - 1];
  assert.ok(mid.opacity > 0.2 && mid.opacity < 0.35, `linear fade (${mid.opacity})`);
  assert.ok(frames.every((f) => f.scale === 1 && f.blur === 20), 'no scale and rest optics on every frame');
  const outFrames = [];
  const hOut = materializeOut(el, null, { onFrame: (f) => outFrames.push(f) });
  assert.equal(outFrames[0].opacity, mid.opacity, 'the reversal starts where the fade was');
  assert.ok(Math.abs(hOut.durationMs - 120 * mid.opacity) < 1e-6, 'and takes only the remaining share');
});

// ── press ───────────────────────────────────────────────────────────────────

// The press pair binds once per process (initPressResponse is idempotent), so
// the delegated listeners are captured the first time and reused.
let PRESS = null;
async function bootPress() {
  const m = await mod();
  if (!PRESS) {
    installDom();
    m.initPressResponse();
    PRESS = LISTENERS.slice();
  }
  const fire = (type, e) => { for (const l of PRESS) if (l.type === type) l.fn(e); };
  return { m, fire };
}

test('u17 · press marks buttons and capsule items, never structure', async () => {
  const { m, fire } = await bootPress();
  const press = (node, e = {}) => {
    m.resetPressState();
    fire('pointerdown', { target: node, button: 0, ...e });
    const v = node.getAttribute('data-pressing');
    fire('pointerup', { target: node });
    m.resetPressState();
    return v;
  };
  const within = (parent, child) => { child.parentNode = parent; return child; };

  assert.equal(press(makeNode('button', { 'data-action': 'save' })), '1', 'a button presses');
  const cap = makeNode('div', {}, ['cpill', 'lg']);
  const capBtn = within(cap, makeNode('button', { 'data-action': 'history-back' }, ['iconbtn']));
  assert.equal(press(capBtn), '1', 'a glass capsule item presses');

  const card = makeNode('div', { 'data-action': 'open-release' }, ['mc-card']);
  assert.equal(press(card), null, 'a clickable card ([data-action] alone) does not bounce');

  const sidebar = makeNode('nav', { id: 'tabs' });
  const row = within(sidebar, makeNode('button', { 'data-action': 'route' }, ['tab']));
  assert.equal(press(row), null, 'a sidebar row does not bounce');

  const seg = makeNode('div', {}, ['seg']);
  const segBtn = within(seg, makeNode('button', { 'data-action': 'seg' }));
  assert.equal(press(segBtn), null, 'a segmented control does not bounce');

  assert.equal(press(makeNode('button', { role: 'tab' })), null, 'a tab does not bounce');
  assert.equal(press(makeNode('button', { role: 'menuitem' })), null, 'a menu row does not bounce');
  const tr = makeNode('tr', {});
  assert.equal(press(within(tr, makeNode('button', {}))), null, 'a control inside a table row does not bounce');
});

// Fix round 2026-09-25 (optimize-16 w1a): the verifier reproduced rows and
// cards that are RENDERED AS BUTTONS bouncing (+ the brightness step) in
// headless Chromium. These are the exact elements, with the markup their
// views emit (file:line of each emitter in the comment).
test('u17 · rows and cards rendered as <button> / [role=button] never bounce (fix round)', async () => {
  const { m, fire } = await bootPress();
  const press = (node) => {
    m.resetPressState();
    fire('pointerdown', { target: node, button: 0 });
    const v = node.getAttribute('data-pressing');
    fire('pointerup', { target: node });
    m.resetPressState();
    return v;
  };
  const CASES = [
    ['music rail release row (screens/music/rail.js)', 'button', {}, ['mrl-row']],
    ['music rail row, selected', 'button', {}, ['mrl-row', 'is-selected']],
    ['catalog group row (catalog/view.js)', 'button', {}, ['disc-row', 'disc-group-row']],
    ['pitching song card (pitching/view.js)', 'button', {}, ['song-card', 'active']],
    ['pitching key card [role=button] (pitching/view.js)', 'div', { role: 'button', tabindex: '0' }, ['pd-k-card']],
    ['music catalog row', 'button', {}, ['mus-crow']],
    ['content post row', 'button', {}, ['prow']],
    ['content posts row', 'button', {}, ['posts-row']],
    ['post card', 'button', {}, ['post-card']],
    ['roster card', 'button', {}, ['roster-card']],
    ['account row', 'button', {}, ['acctrow']],
    ['theme card (settings)', 'button', {}, ['theme-card']],
    ['platform tile', 'button', {}, ['ptile']],
    ['segmented button', 'button', {}, ['jr-seg-btn', 'on']],
    ['explore segment tab', 'button', {}, ['xseg-tab']],
    ['palette filter tab', 'button', {}, ['pal-ftab']],
    ['a chip toggle', 'button', { 'aria-pressed': 'true' }, ['chip']],
    ['a switch', 'button', { role: 'switch' }, ['sn-sw']],
  ];
  for (const [what, tag, attrs, classes] of CASES) {
    const el = makeNode(tag, { 'data-action': 'x', ...attrs }, classes);
    assert.equal(press(el), null, `${what} keeps fill-only feedback`);
    assert.equal(m.pressKind(el), null, `${what}: pressKind is null`);
  }
  // A button INSIDE a card still presses — the card is not the control.
  const card = makeNode('div', {}, ['song-card']);
  const inCard = makeNode('button', {}, ['btn', 'btn-ghost']);
  inCard.parentNode = card;
  assert.equal(press(inCard), '1', 'a .btn inside a card presses');
  // A dropdown's own trigger presses; its menu rows never do.
  const menu = makeNode('div', { role: 'listbox' }, ['sa-dd-menu']);
  const opt = makeNode('button', {}, ['btn']);
  opt.parentNode = menu;
  assert.equal(press(opt), null, 'nothing inside a menu bounces');
});

test('u17 · the press allow-list: buttons, icon controls and glass capsule items', async () => {
  const { m } = await bootPress();
  const kind = (tag, classes, parent, attrs = {}) => {
    const el = makeNode(tag, attrs, classes);
    if (parent) el.parentNode = parent;
    return m.pressKind(el);
  };
  assert.equal(kind('button', ['btn']), 'button');
  assert.equal(kind('button', ['btn', 'btn-accent']), 'button');
  assert.equal(kind('button', ['icon-btn']), 'icon');
  assert.equal(kind('button', ['sn-btn']), 'button');
  assert.equal(kind('button', ['xe-savebtn']), 'button');
  assert.equal(kind('a', ['btn']), 'button');
  assert.equal(kind('button', ['lens-close']), 'icon');
  assert.equal(kind('button', ['whyq']), 'icon', 'the ⓘ disclosure presses like an icon');
  assert.equal(kind('button', []), 'button', 'an unclassed <button> is a button');
  const cap = makeNode('div', {}, ['cpill', 'lg']);
  assert.equal(kind('button', ['iconbtn'], cap), 'capsule');
  assert.equal(kind('button', ['tb-journal-btn'], cap), 'capsule');
  // 2026-09-25 optimize-16 w1ai-b: #wscap is the artist switcher INSIDE
  // #sidebar (layout/shell.js), so its items are sidebar items — fill-only
  // (§3.2). The old synthetic tree had no #sidebar ancestor and pinned a
  // branch production never reached.
  const sb = makeNode('aside', { id: 'sidebar' }, []);
  const ws = makeNode('div', { id: 'wscap' }, ['sb-ws']);
  ws.parentNode = sb;
  assert.equal(kind('button', ['wspill'], ws), null, 'the sidebar artist switcher never bounces');
  assert.equal(kind('button', ['chip']), null, 'a chip is not a button-family control');
  assert.equal(kind('button', ['btn'], null, { 'aria-disabled': 'false', role: 'tab' }), null, 'a tab styled .btn is still a tab');
});

test('u17 · the contact glow centre follows the pointer, and is cleared after release', async () => {
  const { m, fire } = await bootPress();
  const btn = makeNode('button', {}, ['iconbtn']);
  btn._box = { left: 100, top: 10, width: 30, height: 30 };
  m.resetPressState();
  fire('pointerdown', { target: btn, button: 0, clientX: 106, clientY: 25 });
  assert.equal(btn.style.getPropertyValue('--press-x'), '20.0%');
  assert.equal(btn.style.getPropertyValue('--press-y'), '50.0%');
  fire('pointerup', { target: btn });
  // A keyboard press glows from the centre.
  m.resetPressState();
  fire('keydown', { key: 'Enter', target: btn });
  assert.equal(btn.style.getPropertyValue('--press-x'), '50.0%');
  m.resetPressState();
});

// ── close helper, marker and the Reduce-Motion pin (fix round 2026-09-25) ──

test('u17 · materializeClose: opacity-led close, then onGone — never when a re-open interrupts it', async () => {
  installDom();
  const m = await mod();
  const s = surface();
  const trig = makeNode('button', {}, ['sa-dd-btn']);
  run(m.materializeOpen, s, {});
  assert.ok(s.hasAttribute('data-mat'), 'a driven surface carries the permanent [data-mat] marker');
  let gone = 0;
  const h = m.materializeClose(s, trig, () => { gone++; });
  assert.equal(h.durationMs, 120, 'the close is --dur-fast (120ms)');
  tick(60);
  assert.equal(gone, 0, 'not gone mid-close');
  m.materializeOpen(s, trig);            // re-open mid-close
  for (let i = 0; i < 200 && RAF.size; i++) tick(4);
  assert.equal(gone, 0, 'an interrupted close never tears the surface down');
  m.materializeClose(s, trig, () => { gone++; });
  for (let i = 0; i < 200 && RAF.size; i++) tick(4);
  assert.equal(gone, 1, 'a completed close calls onGone once');
});

test('u17 · materializeOpen grows from the trigger rect on --dur-fast', async () => {
  installDom();
  const m = await mod();
  const s = makeNode('div', {}, ['sa-dd-menu']);
  const trig = makeNode('button', {}, ['sa-dd-btn']);
  trig._box = { left: 320, top: 170, width: 120, height: 28 };
  const h = m.materializeOpen(s, trig);
  assert.equal(h.durationMs, 120, '--dur-fast (Standard 120ms in this sheet)');
  assert.equal(h.anchor.from, 'rect');
  assert.equal(Math.round(h.anchor.x), 80, 'anchored on the trigger centre (320+60-300)');
  for (let i = 0; i < 200 && RAF.size; i++) tick(4);
});

test('u17 · a non-glass surface mirrors its opacity into --mat-op (the Reduce Motion pin cannot cut it)', async () => {
  installDom({ reduced: true });
  const m = await mod();
  const s = makeNode('div', {}, ['sa-dd-menu']);
  const seen = [];
  m.materializeIn(s, null, { onFrame: () => seen.push([s.style.opacity, s.style.getPropertyValue('--mat-op')]) });
  tick(75);
  const mid = seen[seen.length - 1];
  assert.equal(mid[0], mid[1], 'inline opacity and --mat-op agree every frame');
  assert.ok(parseFloat(mid[1]) > 0 && parseFloat(mid[1]) < 1, 'mid-fade');
  for (let i = 0; i < 200 && RAF.size; i++) tick(4);
  assert.equal(s.style.getPropertyValue('--mat-op'), '', 'released at rest');
  m.materializeOut(s, null, {});
  for (let i = 0; i < 200 && RAF.size; i++) tick(4);
  assert.equal(s.style.getPropertyValue('--mat-op'), '0', 'a dismissed surface stays at 0 under the pin');
});
