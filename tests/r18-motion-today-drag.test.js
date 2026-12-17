'use strict';

// release-18 · r18-motion — Today drag-reorder (screens/today/drag.js) on the
// shared physics (lib/physics.js):
//   · the grip ARMS on pointerdown and starts only past 10px of travel, and the
//     clone tracks from the pointerdown point (no jump, no lost slop);
//   · the long press is cancelled by >10px of drift (the same slop);
//   · the held clone rubber-bands past the board's edges;
//   · release springs from the pointer velocity on rAF timestamps, and SNAPS
//     (no physics, no frames) under Reduce Motion and the Instant profile.
// A minimal fake DOM — the module only needs a handful of element methods.

const { test, before, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

let D;
before(async () => {
  D = await import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'today', 'drag.js'));
});

// ── fake DOM ────────────────────────────────────────────────────────────────

function classList() {
  const set = new Set();
  return {
    add: (...c) => c.forEach((x) => set.add(x)),
    remove: (...c) => c.forEach((x) => set.delete(x)),
    contains: (c) => set.has(c),
  };
}

function style() {
  const s = { setProperty(k, v) { s[k] = v; }, removeProperty(k) { delete s[k]; } };
  return s;
}

function makeDoc() {
  const doc = {
    body: { style: style(), classList: classList(), children: [], appendChild(n) { this.children.push(n); n.parent = this; } },
    documentElement: { attrs: {}, getAttribute(n) { return this.attrs[n] ?? null; } },
    createElement() { return makeEl(doc, {}); },
    getElementById() { return null; },
  };
  return doc;
}

function makeEl(doc, { rect = { left: 0, top: 0, width: 0, height: 0 }, dataset = {}, closest = () => null } = {}) {
  const el = {
    ownerDocument: doc,
    dataset,
    style: style(),
    classList: classList(),
    children: [],
    parent: null,
    removed: false,
    captured: null,
    appendChild(n) { this.children.push(n); n.parent = this; return n; },
    remove() { this.removed = true; },
    cloneNode() { return makeEl(doc, { rect, dataset: { ...dataset } }); },
    getBoundingClientRect() { return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height }; },
    closest,
    setPointerCapture(id) { this.captured = id; },
    releasePointerCapture() { this.captured = null; },
  };
  return el;
}

function fakeRaf() {
  let q = [];
  let id = 0;
  return {
    request(cb) { id += 1; q.push({ id, cb }); return id; },
    cancel(h) { q = q.filter((e) => e.id !== h); },
    flush(ts) { const cur = q; q = []; cur.forEach((e) => e.cb(ts)); },
    get pending() { return q.length; },
  };
}

let G; // saved globals
let win; // window-level listeners
let raf;
let doc;
let board;
let card;
let grip;
let saves;

function setup({ reduce = false, motion = 'standard' } = {}) {
  win = {};
  raf = fakeRaf();
  doc = makeDoc();
  doc.documentElement.attrs['data-motion'] = motion;
  G = {};
  const set = (k, v) => { G[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
  set('addEventListener', (t, fn) => { (win[t] = win[t] || []).push(fn); });
  set('removeEventListener', (t, fn) => { win[t] = (win[t] || []).filter((f) => f !== fn); });
  set('matchMedia', (q) => ({ matches: reduce && /prefers-reduced-motion/.test(q) }));
  set('requestAnimationFrame', raf.request);
  set('cancelAnimationFrame', raf.cancel);
  set('document', doc);
  set('innerWidth', 1200);
  set('innerHeight', 800);

  const cardRect = { left: 100, top: 100, width: 200, height: 100 };
  card = makeEl(doc, { rect: cardRect, dataset: { wid: 'w1' } });
  grip = makeEl(doc, { dataset: { wid: 'w1' } });
  grip.closest = (sel) => (sel === '[data-action="grab"]' ? grip : null);
  card.closest = (sel) => (sel === '.wcard' ? card : null);
  const boardRect = { left: 0, top: 0, width: 800, height: 600 };
  board = makeEl(doc, { rect: boardRect });
  board.listeners = {};
  board.addEventListener = (t, fn) => { board.listeners[t] = fn; };
  board.querySelector = (sel) => (sel.includes('w1') ? card : null);
  board.querySelectorAll = () => [];
  saves = 0;
  const items = [{ iid: 'w1', tpl: 'none', size: 's', cfg: {} }];
  D.resetDragForTest();
  D.bindBoardDrag(board, {
    getItems: () => items, setItems() {}, getPacked: () => null, setPacked() {},
    cols: () => 4, editing: () => true, rerenderBoard() {}, save: () => { saves += 1; },
    say() {}, closeCfg() {}, repackIfNeeded() {}, suppressPopovers() {},
    addWidget() {}, canAdd: () => false,
  });
}

function teardown() {
  D.resetDragForTest();
  for (const [k, d] of Object.entries(G)) {
    if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
}

const fire = (type, ev) => (win[type] || []).forEach((fn) => fn({ preventDefault() {}, pointerId: 1, ...ev }));
const down = (target, x, y, t = 0) => board.listeners.pointerdown({
  target, clientX: x, clientY: y, pointerId: 1, button: 0, pointerType: 'mouse', timeStamp: t, preventDefault() {},
});
const wrap = () => doc.body.children.find((n) => !n.removed) || null;
const translate = (w) => {
  const m = /translate3d\(([-\d.e]+)px,([-\d.e]+)px/.exec(w.style.transform || '');
  return m ? [Number(m[1]), Number(m[2])] : null;
};

beforeEach(() => setup());
afterEach(() => teardown());

// ── hysteresis ──────────────────────────────────────────────────────────────

test('grip: pointerdown arms, ≤10px of travel does not start a drag', () => {
  down(grip, 150, 120);
  assert.equal(D.isDragging(), false, 'not on pointerdown');
  fire('pointermove', { clientX: 156, clientY: 126, timeStamp: 8 }); // 8.5px
  assert.equal(D.isDragging(), false);
  fire('pointerup', { clientX: 156, clientY: 126, timeStamp: 16 });
  fire('pointermove', { clientX: 300, clientY: 300, timeStamp: 24 });
  assert.equal(D.isDragging(), false, 'a click on the grip never becomes a drag');
  assert.equal(doc.body.children.length, 0, 'no clone was built');
});

test('grip: past 10px the drag starts and tracks from the pointerdown point', () => {
  down(grip, 150, 120); // 50,20 into the card at (100,100)
  fire('pointermove', { clientX: 158, clientY: 128, timeStamp: 8 }); // 11.3px
  assert.equal(D.isDragging(), true);
  const w = wrap();
  assert.ok(w, 'the clone exists');
  // the clone sits at pointer − pointerdown offset: it moved the full 8,8
  assert.deepEqual(translate(w), [108, 108]);
  assert.equal(grip.captured, 1, 'pointer captured on the pointerdown target');
});

test('long press: >10px of drift cancels it (the same slop); ≤10px does not', async () => {
  down(card, 150, 120);
  fire('pointermove', { clientX: 157, clientY: 127, timeStamp: 8 }); // 9.9px
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(D.isDragging(), true, 'small drift still lifts after the hold');
  D.cancelDrag();
  raf.flush(0);
  for (let i = 0; i < 200 && raf.pending; i += 1) raf.flush(i * 8);

  down(card, 150, 120);
  fire('pointermove', { clientX: 158, clientY: 128, timeStamp: 8 }); // 11.3px
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(D.isDragging(), false, 'a scroll, not a press');
});

// ── rubber band ─────────────────────────────────────────────────────────────

test('held clone rubber-bands past the board edge instead of following 1:1', () => {
  down(grip, 150, 120);
  fire('pointermove', { clientX: 170, clientY: 120, timeStamp: 8 });
  // board right edge 800, card 200 wide → x limit 600. Push the pointer so the
  // raw clone x would be 800 (200px over).
  fire('pointermove', { clientX: 850, clientY: 120, timeStamp: 16 });
  const [x, y] = translate(wrap());
  assert.ok(x > 600 && x < 800, `stretched, resisted: ${x}`);
  assert.equal(y, 100, 'inside on y: 1:1');
});

// ── release ─────────────────────────────────────────────────────────────────

function dragAndFling() {
  down(grip, 150, 120);
  let t = 0;
  let x = 150;
  for (let i = 0; i < 10; i += 1) { t += 8; x += 16; fire('pointermove', { clientX: x, clientY: 120, timeStamp: t }); }
  raf.flush(0); // the lift class lands on the frame after pickup (buildClone)
  // pointer at 310 → clone at 260; moving right at 2000 px/s
  fire('pointerup', { clientX: x, clientY: 120, timeStamp: t });
}

test('release (standard): springs home from the release velocity on rAF timestamps', () => {
  dragAndFling();
  assert.equal(D.isDragging(), false);
  const w = wrap();
  assert.ok(w && !w.removed, 'the clone is still flying');
  assert.equal(w.style.transition, 'none', 'no fixed-duration CSS ease after a drag');
  assert.equal(saves, 0, 'not landed yet');
  const xs = [];
  let ts = 5000;
  raf.flush(ts);
  for (let i = 0; i < 400 && raf.pending; i += 1) {
    ts += 1000 / 120;
    raf.flush(ts);
    const p = translate(w);
    if (p) xs.push(p[0]);
  }
  assert.ok(xs[0] > 260, `the fling carried it further right first (${xs[0]})`);
  assert.deepEqual(translate(w), [100, 100], 'lands exactly in the cell');
  assert.equal(w.removed, true);
  assert.equal(saves, 1);
  assert.equal(card.classList.contains('ghost'), false);
});

test('release under prefers-reduced-motion: no physics, lands at once', () => {
  teardown();
  setup({ reduce: true });
  dragAndFling();
  assert.equal(raf.pending, 0, 'nothing scheduled');
  assert.equal(doc.body.children[0].removed, true);
  assert.equal(saves, 1);
});

test('release under the Instant profile: snaps, synchronously, no frames', () => {
  teardown();
  setup({ motion: 'instant' });
  dragAndFling();
  const w = doc.body.children[0];
  assert.equal(raf.pending, 0, 'no spring scheduled');
  assert.deepEqual(translate(w), [100, 100], 'snapped to the cell');
  assert.equal(w.removed, true);
  assert.equal(saves, 1);
});

test('release under Calm: springs (no bounce) — still physics, not a snap', () => {
  teardown();
  setup({ motion: 'calm' });
  dragAndFling();
  assert.ok(raf.pending > 0, 'a spring is running');
  let ts = 0;
  for (let i = 0; i < 600 && raf.pending; i += 1) { raf.flush(ts); ts += 1000 / 60; }
  assert.equal(saves, 1);
});

test('a new drag interrupts a release still in flight: the old clone lands first', () => {
  dragAndFling();
  const first = wrap();
  assert.equal(first.removed, false);
  down(grip, 150, 120);
  fire('pointermove', { clientX: 170, clientY: 120, timeStamp: 500 });
  assert.equal(first.removed, true, 'previous release finished immediately');
  assert.equal(saves, 1);
  assert.equal(D.isDragging(), true);
});
