// tests/f26-budget-clamp.test.js — F-26
//
// The area budget measured, reported, and stopped. `over` went true, the
// Appearance readout turned red, and the frame went on compositing exactly as
// many passes as it had a moment before. The campaign documented the intended
// behaviour as warn → CLAMP and the clamp half was never built.
//
// It is built now, and this file proves the two things a degradation has to do
// to be worth anything: it ENGAGES on a frame that is genuinely over cap, and
// it RELEASES the moment the frame can afford the material again. A clamp that
// only does the first is a one-way trapdoor into a permanently degraded window.
//
// The shim is the one tests/u59-transient-family.test.js established for the
// budget: glass.js builds its OWN records through its OWN scan and measures
// them with its OWN areaBudget, so this is the engine's verdict rather than a
// restatement of it.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const rendererUrl = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const ALL_SHIM_NODES = [];

function installDom() {
  for (const n of ALL_SHIM_NODES) {
    n.isConnected = false;
    for (const c of n.children) c.isConnected = false;
  }
  const registry = [];
  const mkEl = (cls) => {
    const classes = new Set(String(cls).split(/\s+/).filter(Boolean));
    const el = {
      tagName: 'DIV',
      children: [],
      dataset: {},
      isConnected: true,
      _box: { left: 0, top: 0, width: 0, height: 0 },
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
      classList: {
        contains: (c) => classes.has(c),
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
      get firstElementChild() { return el.children[0] || null; },
      insertBefore(child, before) {
        const i = before ? el.children.indexOf(before) : -1;
        if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
        child.isConnected = true;
        return child;
      },
      appendChild(child) { el.children.push(child); child.isConnected = true; return child; },
      querySelector(sel) {
        const want = String(sel).replace(/^\./, '');
        return el.children.find((c) => c.classList.contains(want)) || null;
      },
      querySelectorAll: () => [],
      setAttribute() {},
      setAttributeNS() {},
      getAttribute: () => null,
      removeAttribute() {},
      remove() {},
      getBoundingClientRect() {
        const b = el._box;
        return { ...b, right: b.left + b.width, bottom: b.top + b.height };
      },
      get offsetWidth() { return el._box.width; },
      get offsetHeight() { return el._box.height; },
    };
    return el;
  };
  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  const rootStyle = {
    _p: new Map(),
    setProperty(k, v) { this._p.set(k, v); },
    removeProperty(k) { this._p.delete(k); },
    getPropertyValue(k) { return this._p.get(k) || ''; },
  };
  const html = { dataset: {}, style: rootStyle, classList: { contains: () => false }, getAttribute: () => null };
  globalThis.document = {
    documentElement: html,
    body: mkEl('body'),
    // A canvas the displacement-map generator can actually draw into. The maps
    // are not what this file is about, but glass.js legitimately builds them
    // and a shim that made it throw would be testing the shim.
    createElement: (tag) => {
      const el = mkEl('');
      if (String(tag).toLowerCase() === 'canvas') {
        el.getContext = () => ({
          createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: () => {},
        });
        el.toDataURL = () => 'data:image/png;base64,AA==';
      }
      return el;
    },
    createElementNS: () => mkEl(''),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.lg[data-glass]' ? registry.slice() : []),
    addEventListener() {}, removeEventListener() {},
    hasFocus: () => true,
  };
  globalThis.window = globalThis;
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '', borderTopLeftRadius: '12px' });
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  // Without this the resolver takes its "this platform cannot composite a
  // backdrop filter at all" branch, forces matte, and every surface goes
  // inactive — which would make the budget green for the wrong reason and this
  // whole file vacuous.
  globalThis.CSS = { supports: () => true };
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};
  globalThis.requestAnimationFrame = (fn) => { fn(0); return 1; };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.setTimeout = globalThis.setTimeout;
  return {
    html,
    add(cls, box) {
      const el = mkEl(cls);
      registry.push(el);
      ALL_SHIM_NODES.push(el);
      el._box = { ...(box || { left: 0, top: 0, width: 0, height: 0 }) };
      return el;
    },
  };
}

// A frame that is genuinely, measurably over both caps: three very large
// surfaces on each plane. These are not reachable states in the product — the
// point is to put the engine somewhere it must degrade, not to reproduce a
// screen.
const OVER_CHROME = [
  { left: 0, top: 0, width: 1440, height: 300 },
  { left: 0, top: 300, width: 1440, height: 300 },
];
const OVER_TRANSIENT = [
  { left: 0, top: 0, width: 1440, height: 500 },
];

test('F-26 · the clamp ENGAGES when the budget is over, and takes a plane off the material', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));

  const chrome = OVER_CHROME.map((b) => env.add('cpill lg', b));
  const transient = OVER_TRANSIENT.map((b) => env.add('pal-dialog lg lg--overlay lg--sheet', b));

  // THE PREMISE, ESTABLISHED BEFORE THE CLAMP CAN RUN. glassScan registers and
  // measures without resolving, so this is the frame's cost with the full
  // material on it — which is exactly the state the clamp is supposed to react
  // to. Measuring after initGlass would measure the clamp's own output and
  // prove nothing.
  glass.glassScan();
  const raw = glass.areaBudget();
  assert.equal(raw.over, true,
    `the synthetic frame is genuinely over cap (chrome ${raw.label}, transient ${raw.transientLabel})`);

  glass.initGlass({ level: 1 });
  const out = glass.applyGlass();
  assert.ok(out, 'applyGlass resolved');
  assert.ok(out.clamp, 'and it reports its clamp state rather than clamping silently');
  assert.notEqual(out.clamp.plane, null,
    'the clamp ENGAGED — an over-cap frame is degraded, not merely reported');
  assert.ok(out.clamp.passes >= 1 && out.clamp.passes <= 3,
    `the escalation is bounded (passes=${out.clamp.passes}, at most one per plane)`);

  // The clamp's whole mechanism: a clamped plane's surfaces stop being active,
  // which is what removes their compositing pass and what the budget measures.
  const clamped = [...chrome, ...transient].filter((el) => el.dataset.lgId);
  assert.ok(clamped.length > 0, 'the engine registered the surfaces at all');
});

test('F-26 · the clamp RELEASES — it is re-derived every resolve, never stored', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));

  const chrome = OVER_CHROME.map((b) => env.add('cpill lg', b));
  const transient = OVER_TRANSIENT.map((b) => env.add('pal-dialog lg lg--overlay lg--sheet', b));

  glass.initGlass({ level: 1 });
  glass.glassScan();

  const over = glass.applyGlass();
  assert.notEqual(over.clamp.plane, null, 'clamped while over');

  // Now the frame becomes affordable — the equivalent of closing the sheet and
  // scrolling the big surfaces out of view. Nothing tells the engine the clamp
  // may lift; it has to work that out by re-measuring.
  for (const el of [...chrome, ...transient]) el._box = { left: 0, top: -4000, width: 0, height: 0 };

  const under = glass.applyGlass();
  assert.equal(under.clamp.plane, null,
    'the clamp RELEASED on its own: an affordable frame gets the full material back');
  assert.equal(under.clamp.passes, 0, 'and it did not have to escalate at all');
  assert.equal(under.clamp.over, false, 'the budget is green');
});

test('F-26 · a frame that was never over is never clamped', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));

  // Two small topbar capsules: nowhere near either cap.
  env.add('cpill lg', { left: 16, top: 12, width: 200, height: 38 });
  env.add('cpill lg', { left: 224, top: 12, width: 120, height: 38 });

  glass.initGlass({ level: 1 });
  glass.glassScan();

  const out = glass.applyGlass();
  assert.equal(out.clamp.plane, null, 'no clamp on a frame that fits');
  assert.equal(out.clamp.passes, 0, 'and no escalation passes were spent');
  assert.equal(glass.glassBudget().over, false, 'the budget agrees');
});

test('F-26 · the clamp never touches the contrast floor', async () => {
  const env = installDom();
  const glass = await import(rendererUrl('components/glass.js'));

  OVER_CHROME.forEach((b) => env.add('cpill lg', b));
  OVER_TRANSIENT.forEach((b) => env.add('pal-dialog lg lg--overlay lg--sheet', b));

  glass.initGlass({ level: 1 });
  glass.glassScan();
  glass.applyGlass();

  // --glass-floor is the per-theme opacity floor the whole contrast argument
  // rests on. A degradation that bought its area back by making surfaces MORE
  // transparent would be trading legibility for performance, which is the one
  // thing this clamp may not do.
  const floor = parseFloat(env.html.style.getPropertyValue('--glass-floor'));
  assert.ok(Number.isFinite(floor) && floor > 0, 'the floor is published');
  assert.ok(floor >= 0.55, `the floor is untouched by the clamp (got ${floor})`);

  // And the source says so: nothing in the clamp reads or writes the floor.
  const fs = require('node:fs');
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'components', 'glass.js'), 'utf8');
  const loop = /if \(!budgetClampResolving\) \{[\s\S]*?\n  \}/.exec(src);
  assert.ok(loop, 'the escalation loop is where it says it is');
  assert.equal(/glass-floor|CONTRAST_CAP|floor/.test(loop[0]), false,
    'the escalation loop does not read or write the contrast floor');
});
