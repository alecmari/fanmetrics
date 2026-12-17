'use strict';

// tests/r19-b-focus-layers.test.js — 1.9 Plan B, Task 10 (K11, F8, A11Y-01):
// one focus manager for every dialog, drawer and sheet.
//
// core/focus-layers.js holds ONE stack of layers. The top layer owns the
// keyboard: Escape closes it (and only it) and returns focus to its opener;
// Tab cycles inside it while it is modal. Every older trap in the renderer
// (components/dialog-focus.js, core/overlay-modality.js, the confirm dialog,
// the Ask sheet, the About card, the artist tools' keep sheet, the goal
// editor, the import and artist-window modals, the chrome popovers' Escape)
// is a layer on this stack now, so there is one keydown trap in the renderer.
//
// The DOM is the hand-rolled stub idiom of tests/confirm-modal.test.js (there
// is no jsdom in this repo).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { grepRepo } = require('./helpers/grep-repo');

const SOCIAL = path.join(__dirname, '..', 'renderer', 'social');
let FL;
let pushLayer; let popLayer; let topLayer; let handleLayerKeydown;

// ── the stub document ──────────────────────────────────────────────────────
let focused = null;
let doc = null;

function makeDoc() {
  const listeners = [];
  const byId = new Map();
  const d = {
    activeElement: null,
    listeners,
    addEventListener(type, fn, opts) {
      listeners.push({ type, fn, capture: opts === true || !!(opts && opts.capture) });
    },
    removeEventListener(type, fn) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    getElementById: (id) => byId.get(id) || null,
    querySelector: () => null,
    contains: (n) => !!n && n.isConnected !== false,
    _byId: byId,
  };
  return d;
}

// A node: `stop` says whether it is a Tab stop (what querySelectorAll of the
// focusable selector returns from its ancestors).
function node(name, { parent = null, stop = true } = {}) {
  const n = {
    name,
    parent,
    children: [],
    stop,
    isConnected: true,
    offsetWidth: 10,
    offsetHeight: 10,
    attrs: {},
    hasAttribute(a) { return Object.prototype.hasOwnProperty.call(this.attrs, a); },
    getAttribute(a) { return this.hasAttribute(a) ? this.attrs[a] : null; },
    setAttribute(a, v) { this.attrs[a] = String(v); },
    focus() { focused = n; doc.activeElement = n; },
    contains(other) {
      for (let p = other; p; p = p.parent) if (p === n) return true;
      return false;
    },
    _all() {
      const out = [];
      const walk = (x) => { for (const c of x.children) { out.push(c); walk(c); } };
      walk(n);
      return out;
    },
    querySelectorAll() { return n._all().filter((c) => c.stop); },
    querySelector(sel) { return sel === 'h1, h2' ? (n._all().find((c) => c.name === 'h1') || null) : null; },
  };
  if (parent) parent.children.push(n);
  return n;
}

const key = (k, shiftKey = false) => ({
  key: k,
  shiftKey,
  prevented: 0,
  stopped: 0,
  preventDefault() { this.prevented += 1; },
  stopPropagation() { this.stopped += 1; },
  stopImmediatePropagation() { this.stopped += 1; },
});
const esc = () => key('Escape');
const tab = (shift = false) => key('Tab', shift);

test.before(async () => {
  FL = await import(pathToFileURL(path.join(SOCIAL, 'core', 'focus-layers.js')).href);
  ({ pushLayer, popLayer, topLayer, handleLayerKeydown } = FL);
});

test.beforeEach(() => {
  FL.__resetFocusLayersForTest();
  focused = null;
  doc = makeDoc();
  globalThis.document = doc;
});

test.after(() => { delete globalThis.document; });

// A page with two openers and two layers, each holding two stops.
function world() {
  const page = node('page');
  const btnA = node('btnA', { parent: page });
  const btnB = node('btnB', { parent: page });
  const A = node('A', { parent: page, stop: false });
  const a1 = node('a1', { parent: A });
  const a2 = node('a2', { parent: A });
  const B = node('B', { parent: page, stop: false });
  const b1 = node('b1', { parent: B });
  const b2 = node('b2', { parent: B });
  return { page, btnA, btnB, A, a1, a2, B, b1, b2 };
}

// ── the brief's own assertions ──────────────────────────────────────────────

test('Esc closes only the top layer and returns focus to its opener', () => {
  const { btnA, btnB, A, B } = world();
  let closedA = false; let closedB = false;
  const closeA = () => { closedA = true; };
  const closeB = () => { closedB = true; };
  const a = pushLayer({ root: A, opener: btnA, onClose: closeA, modal: true });
  pushLayer({ root: B, opener: btnB, onClose: closeB, modal: false });
  assert.equal(handleLayerKeydown(esc()), true);
  assert.deepEqual([closedA, closedB], [false, true]);
  assert.equal(focused, btnB); assert.equal(topLayer().id, a);
});

test('Tab never leaves the top layer', () => {
  const { btnA, btnB, A, a1, B, b1, b2 } = world();
  pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: true });

  // last focusable + Tab -> first focusable of B
  b2.focus();
  let e = tab();
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(e.prevented, 1, 'the Tab never reaches the page');
  assert.equal(focused, b1);

  // first focusable + Shift-Tab -> last focusable of B
  e = tab(true);
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(focused, b2);

  // focus that slipped into the layer below (or the page) is pulled back into B
  a1.focus();
  handleLayerKeydown(tab());
  assert.equal(focused, b1, 'Tab from the layer below lands on B, not on A');
  a1.focus();
  handleLayerKeydown(tab(true));
  assert.equal(focused, b2, 'Shift-Tab from outside lands on B\'s last stop');

  // between inner stops the browser moves focus itself
  b1.focus();
  e = tab();
  assert.equal(handleLayerKeydown(e), false);
  assert.equal(e.prevented, 0);
});

test('an opener that left the page falls back to the layer below, then the page title', () => {
  const { btnA, btnB, A, a2, B } = world();
  const main = node('main');
  const h1 = node('h1', { parent: main, stop: false });
  doc._byId.set('main-content', main);

  pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  a2.focus(); // the last thing focused in A before B covered it
  pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: true });
  btnB.isConnected = false; // B's opener was re-rendered away
  handleLayerKeydown(esc());
  assert.equal(focused, a2, 'falls back to the last focused element of the layer below');

  // Now A's opener and A's own content are both gone: the page title.
  btnA.isConnected = false;
  a2.isConnected = false;
  handleLayerKeydown(esc());
  assert.equal(focused, h1, 'falls back to the page title (what a route change focuses)');
  assert.equal(h1.getAttribute('tabindex'), '-1', 'the title takes programmatic focus only');
  assert.equal(topLayer(), null);
});

test('there is one keydown trap in the renderer', () => {
  // Tab uses that are NOT focus traps, each with its reason (ruling R9).
  const ALLOW = {
    // A combobox's key table: Tab closes the open list silently and lets the
    // browser move focus on. It never holds focus anywhere.
    // The Content toolbar menu: Tab clicks its trigger to close the menu and
    // lets focus move on natively.
    // The house dropdown: Tab closes an open list (returnFocus: false) and
    // lets focus move on.
    'renderer/social/components/dropdown.js': 'Tab closes the open list and moves on',
    // (The calendar's event popover was here until fix round 1: it is a
    // watched layer on the stack now, see the calendar test below.)
  };
  const isAllowed = (hit) => Object.keys(ALLOW).some((f) => hit.startsWith(`${f}:`));
  // Ruling R10: the capture panel is scanned too but belongs to Plan C; a hit
  // there is excluded by path here and listed in the task report instead.
  const notCapture = (hit) => !hit.startsWith('renderer/social/capture-panel/');

  // The brief's grep, verbatim, with the allowlist applied.
  assert.deepEqual(grepRepo(/key === 'Tab'/, ['renderer/social'], ['.js'])
    .filter((f) => !f.includes('core/focus-layers.js'))
    .filter(notCapture)
    .filter((f) => !isAllowed(f)), []);
  // …and its mirror: a trap is as often written `key !== 'Tab') return`.
  assert.deepEqual(grepRepo(/key\s*!==?\s*['"]Tab['"]|key\s*===?\s*"Tab"/, ['renderer/social'], ['.js'])
    .filter((f) => !f.includes('core/focus-layers.js'))
    .filter(notCapture)
    .filter((f) => !isAllowed(f)), []);
  // Every allowlisted file still has its Tab use (a stale entry is an error).
  for (const f of Object.keys(ALLOW)) {
    assert.ok(grepRepo(/key === 'Tab'/, [f], ['.js']).length > 0, `${f} still uses Tab (else drop it from the allowlist)`);
  }
});

// ── the stack's contract beyond the brief ──────────────────────────────────

test('one capture-phase keydown listener, live only while something is on the stack', () => {
  const { btnA, A } = world();
  assert.equal(doc.listeners.length, 0, 'nothing listens while the stack is empty');
  const id = pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  assert.equal(doc.listeners.length, 1);
  assert.equal(doc.listeners[0].type, 'keydown');
  assert.equal(doc.listeners[0].capture, true, 'capture: the stack decides before any other handler');
  const id2 = pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  assert.equal(doc.listeners.length, 1, 'a second layer adds no second listener');
  popLayer(id);
  assert.equal(doc.listeners.length, 1, 'still one while a layer is up');
  popLayer(id2);
  assert.equal(doc.listeners.length, 0, 'the listener goes when the stack empties');
});

test('the listener is the one place handleLayerKeydown runs, and a consumed Escape stops there', () => {
  const { btnA, A } = world();
  let closed = 0;
  pushLayer({ root: A, opener: btnA, onClose: () => { closed += 1; }, modal: true });
  const e = esc();
  doc.listeners[0].fn(e);
  assert.equal(closed, 1);
  assert.ok(e.prevented >= 1 && e.stopped >= 1, 'consumed: no other handler closes a second surface');
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'core', 'focus-layers.js'), 'utf8');
  const callers = grepRepo(/handleLayerKeydown\(/, ['renderer/social'], ['.js'])
    .filter((f) => !f.startsWith('renderer/social/core/focus-layers.js'));
  assert.deepEqual(callers, [], 'no other module calls handleLayerKeydown');
  assert.match(src, /addEventListener\('keydown', _onKeydown, true\)/);
});

test('a layer whose owner keeps Escape is passed over, and Escape goes on to that owner', () => {
  const { A, a1 } = world();
  pushLayer({ root: A, modal: true }); // no onClose: app.js's ladder owns its Escape
  const e = esc();
  assert.equal(handleLayerKeydown(e), false);
  assert.equal(e.prevented + e.stopped, 0, 'untouched');
  a1.focus();
  assert.equal(handleLayerKeydown(tab(true)), true, 'but Tab is still trapped inside it');
});

test('a layer can refuse to close (onClose returns false) and keeps the key', () => {
  const { btnA, A } = world();
  const id = pushLayer({ root: A, opener: btnA, onClose: () => false, modal: true });
  assert.equal(handleLayerKeydown(esc()), true);
  assert.equal(topLayer().id, id, 'still open');
});

test('a non-modal top layer owns Escape but does not trap Tab', () => {
  const { btnB, B, b2 } = world();
  pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: false });
  b2.focus();
  const e = tab();
  assert.equal(handleLayerKeydown(e), false);
  assert.equal(e.prevented, 0);
});

test('a stated ring is cycled through explicitly (the confirm dialog\'s two buttons)', () => {
  const { A, a1, a2 } = world();
  pushLayer({ root: A, modal: true, onClose: () => {}, ring: () => [a1, a2], cycle: 'every' });
  a1.focus();
  const e = tab();
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(e.prevented, 1);
  assert.equal(focused, a2);
  handleLayerKeydown(tab());
  assert.equal(focused, a1, 'wraps');
});

test('other keys reach the top layer\'s own onKeydown and nothing else', () => {
  const { A } = world();
  const seen = [];
  pushLayer({ root: A, modal: true, onClose: () => {}, onKeydown: (e) => { seen.push(e.key); return e.key === 'Enter'; } });
  assert.equal(handleLayerKeydown(key('Enter')), true);
  assert.equal(handleLayerKeydown(key('a')), false);
  assert.deepEqual(seen, ['Enter', 'a']);
});

test('popLayer returns focus to the opener; popping a layer that is not on top moves no focus', () => {
  const { btnA, btnB, A, B, b1 } = world();
  const a = pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  const b = pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: true });
  b1.focus();
  assert.equal(popLayer(a), true);
  assert.equal(focused, b1, 'the layer below left quietly');
  assert.equal(popLayer(a), false, 'a second pop is a no-op');
  assert.equal(popLayer(b), true);
  assert.equal(focused, btnB);
  pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: true });
  btnB.focus();
  popLayer(topLayer().id, { restoreFocus: false });
  assert.equal(focused, btnB, 'restoreFocus: false leaves focus to the owner');
});

test('a watched layer is on the stack exactly while its surface is on the page', () => {
  const { A, a1, a2 } = world();
  let present = false;
  const unwatch = FL.watchLayer({ present: () => present, root: () => A, modal: true });
  assert.equal(doc.listeners.length, 1, 'a watch keeps the one listener live');
  a2.focus();
  assert.equal(handleLayerKeydown(tab()), false, 'absent: nothing to trap');
  present = true;
  assert.equal(handleLayerKeydown(tab()), true, 'present: synced onto the stack at the keypress');
  assert.equal(focused, a1);
  present = false;
  assert.equal(handleLayerKeydown(tab()), false, 'gone again');
  assert.equal(topLayer(), null);
  unwatch();
  assert.equal(doc.listeners.length, 0);
});

test('a layer pushed while a watched surface is open lands above it', () => {
  const { btnB, A, B } = world();
  FL.watchLayer({ selector: '.wa', present: () => true, root: () => A, modal: true });
  const b = pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: true });
  assert.equal(topLayer().id, b);
});

// ── fix round 1 ─────────────────────────────────────────────────────────────

// A2 · ruling R72: layers carry a rank. The stack is ordered by rank first and
// join order second, so a layer that joins late lands above its own rank and
// below every higher one.
test('R72: the confirm stays on top when a watched layer appears and a covering layer is pushed after it', () => {
  const { btnA, A, a1, a2, B, b1, b2 } = world();
  const C = node('C', { stop: false });
  node('c1', { parent: C });
  const closed = [];
  const confirm = pushLayer({
    root: A, opener: btnA, rank: FL.LAYER_RANK.confirm, modal: true,
    onClose: () => { closed.push('confirm'); }, ring: () => [a1, a2], cycle: 'every',
  });
  // The Journal's covering layer (no onClose: app.js owns its Escape) is
  // installed by a resize while the confirm is up…
  pushLayer({ root: C, modal: true, cycle: 'every' });
  // …and a watched sheet appears under it.
  let sheet = false;
  FL.watchLayer({ present: () => sheet, root: () => B, onClose: () => { closed.push('sheet'); }, ring: () => [b1, b2] });
  sheet = true;
  a1.focus();
  let e = tab();
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(topLayer().id, confirm, 'the confirm is still the top layer');
  assert.equal(focused, a2, 'Tab cycles the confirm\'s ring');
  handleLayerKeydown(tab());
  assert.equal(focused, a1, 'and wraps inside it');
  e = esc();
  assert.equal(handleLayerKeydown(e), true);
  assert.deepEqual(closed, ['confirm'], 'Escape closes the confirm only');
  assert.ok(e.prevented >= 1 && e.stopped >= 1, 'and is consumed there');
  assert.equal(focused, btnA, 'focus goes back to the confirm\'s opener');
});

test('R72: the Ask sheet rejoining after the palette closes lands below an open confirm', () => {
  const { btnA, A, a1, a2, B, b1, b2 } = world();
  let paletteOpen = true;
  const closed = [];
  FL.watchLayer({
    present: () => !paletteOpen, root: () => B,
    onClose: () => { closed.push('sheet'); }, ring: () => [b1, b2],
  });
  const confirm = pushLayer({
    root: A, opener: btnA, rank: FL.LAYER_RANK.confirm, modal: true,
    onClose: () => { closed.push('confirm'); }, ring: () => [a1, a2], cycle: 'every',
  });
  paletteOpen = false; // the palette closes: the sheet is present again
  a2.focus();
  handleLayerKeydown(tab());
  assert.equal(topLayer().id, confirm);
  assert.equal(focused, a1, 'Tab stays in the confirm');
  handleLayerKeydown(esc());
  assert.deepEqual(closed, ['confirm']);
  assert.equal(topLayer().root, B, 'the sheet is the top layer once the confirm has gone');
  handleLayerKeydown(esc());
  assert.deepEqual(closed, ['confirm', 'sheet']);
});

test('R72: the default rank keeps join order, and the ranks are named', () => {
  assert.deepEqual({ ...FL.LAYER_RANK }, { base: 0, confirm: 2 });
  assert.ok(Object.isFrozen(FL.LAYER_RANK));
  const { A, B } = world();
  const C = node('C', { stop: false });
  const a = pushLayer({ root: A, onClose: () => {} });
  assert.equal(topLayer().id, a);
  const b = pushLayer({ root: B, onClose: () => {} });
  assert.equal(topLayer().id, b, 'a later push of the same rank lands on top');
  FL.watchLayer({ present: () => true, root: () => C, onClose: () => {} });
  handleLayerKeydown(key('a'));
  assert.equal(topLayer().root, C, 'a watched layer joining later lands on top too');
  const hi = pushLayer({ root: A, rank: FL.LAYER_RANK.confirm, onClose: () => {} });
  const lo = pushLayer({ root: B, onClose: () => {} });
  assert.equal(topLayer().id, hi, 'a lower rank joining later lands under the higher one');
  popLayer(hi);
  assert.equal(topLayer().id, lo);
});

// A3: a callback that throws is logged, and never reaches the key handler.
function spyConsoleError() {
  const calls = [];
  const orig = console.error;
  console.error = (...args) => { calls.push(args.map(String).join(' ')); };
  return { calls, restore: () => { console.error = orig; } };
}

test('A3: a throwing onClose is logged and is a refusal: the layer stays and Escape is still consumed', () => {
  const { btnA, A } = world();
  const spy = spyConsoleError();
  try {
    const id = pushLayer({ root: A, opener: btnA, onClose: () => { throw new Error('boom'); } });
    const e = esc();
    assert.equal(handleLayerKeydown(e), true);
    assert.equal(topLayer().id, id, 'the layer stays');
    assert.ok(e.prevented >= 1 && e.stopped >= 1, 'the key is consumed');
    assert.equal(spy.calls.length, 1);
    assert.match(spy.calls[0], /^\[focus-layers\] onClose failed/);
    assert.match(spy.calls[0], /boom/);
  } finally { spy.restore(); }
});

test('A3: a throwing ring is logged and treated as an empty ring (focus held)', () => {
  const { A, a1 } = world();
  const spy = spyConsoleError();
  try {
    pushLayer({ root: A, onClose: () => {}, ring: () => { throw new Error('ring boom'); } });
    a1.focus();
    const e = tab();
    assert.equal(handleLayerKeydown(e), true);
    assert.equal(e.prevented, 1, 'nothing to land on: focus is held');
    assert.equal(e.stopped, 0, 'Tab is never stopped');
    assert.equal(spy.calls.length, 1);
    assert.match(spy.calls[0], /^\[focus-layers\] ring failed/);
  } finally { spy.restore(); }
});

test('A3: a throwing onKeydown is logged and the key is not consumed', () => {
  const { A } = world();
  const spy = spyConsoleError();
  try {
    pushLayer({ root: A, onClose: () => {}, onKeydown: () => { throw new Error('kd'); } });
    const e = key('Enter');
    assert.equal(handleLayerKeydown(e), false);
    assert.equal(e.prevented + e.stopped, 0);
    assert.equal(spy.calls.length, 1);
    assert.match(spy.calls[0], /^\[focus-layers\] onKeydown failed/);
  } finally { spy.restore(); }
});

test('A3: a throwing root and a bad selector are logged and resolve to nothing', () => {
  const { a1 } = world();
  const spy = spyConsoleError();
  try {
    doc.querySelector = () => { throw new SyntaxError('bad selector'); };
    pushLayer({ root: () => { throw new Error('root boom'); }, onClose: () => {} });
    a1.focus();
    assert.equal(handleLayerKeydown(tab()), false, 'no root: Tab left alone, as today');
    const unwatch = FL.watchLayer({ selector: '[[bad', onClose: () => {} });
    handleLayerKeydown(key('x'));
    assert.ok(spy.calls.some((c) => /^\[focus-layers\] root failed/.test(c)), spy.calls.join('\n'));
    assert.ok(spy.calls.some((c) => /^\[focus-layers\] selector failed/.test(c)), spy.calls.join('\n'));
    unwatch();
  } finally { spy.restore(); }
});

test('A3: every catch in the stack logs with the module\'s prefix', () => {
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'core', 'focus-layers.js'), 'utf8');
  const catches = src.match(/catch \((\w+)\) \{[^}]*\}/g) || [];
  assert.ok(catches.length >= 5);
  for (const c of catches) assert.match(c, /_log\(/, `a catch that does not log: ${c}`);
  assert.match(src, /console\.error\(`\[focus-layers\] \$\{what\} failed`/);
});

// B1: Tab is held by the nearest modal layer, not only by a modal top layer.
test('B1: focus in a non-modal layer above a modal one goes back into the modal layer beside the opener', () => {
  const page = node('page');
  const A = node('A', { parent: page, stop: false });
  const a1 = node('a1', { parent: A });
  const a2 = node('a2', { parent: A }); // the dropdown's button
  const a3 = node('a3', { parent: A });
  const B = node('B', { parent: page, stop: false }); // the portaled list
  const b1 = node('b1', { parent: B });
  pushLayer({ root: A, onClose: () => {}, modal: true });
  pushLayer({ root: B, opener: a2, onClose: () => {}, modal: false });
  b1.focus();
  let e = tab();
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(focused, a3, 'Tab: the stop after the opener');
  assert.equal(e.prevented, 1);
  assert.equal(e.stopped, 0, 'Tab is never stopped (the list still hears it and closes)');
  b1.focus();
  e = tab(true);
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(focused, a1, 'Shift+Tab: the stop before the opener');
  // An opener outside the ring: the ring's edge.
  FL.__resetFocusLayersForTest();
  const outside = node('outside', { parent: page });
  pushLayer({ root: A, onClose: () => {}, modal: true });
  pushLayer({ root: B, opener: outside, onClose: () => {}, modal: false });
  b1.focus();
  handleLayerKeydown(tab());
  assert.equal(focused, a1, 'Tab: the first stop');
  b1.focus();
  handleLayerKeydown(tab(true));
  assert.equal(focused, a3, 'Shift+Tab: the last stop');
  // Focus in the modal layer itself: its own trap, through the layer above.
  a3.focus();
  handleLayerKeydown(tab());
  assert.equal(focused, a1, 'wraps at the modal layer\'s end');
  // Escape still goes to the top layer.
  let closedB = false;
  FL.__resetFocusLayersForTest();
  pushLayer({ root: A, onClose: () => { throw new Error('A must not close'); }, modal: true });
  pushLayer({ root: B, opener: a2, onClose: () => { closedB = true; }, modal: false });
  handleLayerKeydown(esc());
  assert.equal(closedB, true);
});

test('B1: with no modal layer anywhere, Tab is not touched', () => {
  const { btnA, btnB, A, a2, B, b2 } = world();
  pushLayer({ root: A, opener: btnA, onClose: () => {}, modal: false });
  pushLayer({ root: B, opener: btnB, onClose: () => {}, modal: false });
  for (const at of [a2, b2, btnA]) {
    at.focus();
    const e = tab();
    assert.equal(handleLayerKeydown(e), false);
    assert.equal(e.prevented + e.stopped, 0);
    assert.equal(focused, at);
  }
});

test('modal: \'inside\' holds Tab only while focus is already inside, with the layer\'s own mover', () => {
  const { btnA, A, a1 } = world();
  const moved = [];
  pushLayer({ root: A, modal: 'inside', onClose: () => {}, tab: (ev, root) => { moved.push(root.name); ev.preventDefault(); return true; } });
  btnA.focus();
  let e = tab();
  assert.equal(handleLayerKeydown(e), false, 'focus on the page: never pulled in');
  assert.equal(e.prevented, 0);
  a1.focus();
  e = tab();
  assert.equal(handleLayerKeydown(e), true);
  assert.deepEqual(moved, ['A'], 'inside: the layer\'s mover steps');
});

test('takesEscape: a layer can pass one Escape on untouched', () => {
  const { A } = world();
  let closed = 0;
  let takes = false;
  pushLayer({ root: A, onClose: () => { closed += 1; }, takesEscape: () => takes });
  let e = esc();
  assert.equal(handleLayerKeydown(e), false);
  assert.equal(e.prevented + e.stopped, 0);
  takes = true;
  e = esc();
  assert.equal(handleLayerKeydown(e), true);
  assert.equal(closed, 1);
});

// A1: the calendar's event popover is a watched layer on the stack.
test('A1: the calendar popover is a layer: Tab inside only, never pulled in, stands down under a modal, Escape clicks its close', async () => {
  const fit = await import(pathToFileURL(path.join(SOCIAL, 'screens', 'event-calendar', 'fit.js')).href);
  const page = node('page', { stop: false });
  const main = node('main', { parent: page, stop: false });
  const cell = node('cell', { parent: main });
  const pop = node('pop', { parent: main, stop: false });
  const open = node('open', { parent: pop });
  const x = node('x', { parent: pop });
  let clicks = 0;
  x.click = () => { clicks += 1; };
  for (const n of [page, main, cell, pop, open, x]) {
    n.closest = (sel) => {
      for (let p = n; p; p = p.parent) {
        if (sel === '.cal-main .cal-pop' && p === pop) return pop;
        if (sel === '.cal-page' && p === page) return page;
      }
      return null;
    };
  }
  let popOpen = true;
  let modalEl = null;
  page.querySelector = (sel) => {
    if (sel === '.cal-main .cal-pop') return popOpen ? pop : null;
    if (sel === '.cal-pop .pop-x') return popOpen ? x : null;
    return null;
  };
  doc.querySelector = (sel) => (sel === '.cal-page' ? page : null);
  doc.querySelectorAll = (sel) => (sel === '[aria-modal="true"]' && modalEl ? [modalEl] : []);
  doc.body = node('body');
  const spec = fit.calPopLayer();
  assert.equal(spec.modal, 'inside');
  const unwatch = FL.watchLayer(spec);
  try {
    // Focus on the page: Tab is the browser's.
    cell.focus();
    let e = tab();
    assert.equal(handleLayerKeydown(e), false);
    assert.equal(e.prevented, 0, 'never pulls focus in from the page');
    assert.equal(topLayer().root, pop, 'but the popover is on the stack');
    // Focus inside: fit's own trapTab steps through the popover's controls.
    open.focus();
    e = { ...tab(), target: open };
    assert.equal(handleLayerKeydown(e), true);
    assert.equal(focused, x);
    e = { ...tab(), target: x };
    handleLayerKeydown(e);
    assert.equal(focused, open, 'wraps inside the popover');
    // A modifier or a field: passed on.
    e = { ...tab(), target: open, metaKey: true };
    assert.equal(handleLayerKeydown(e), false);
    // Escape clicks the close button; focus is left to the close action.
    e = { ...esc(), target: open };
    assert.equal(handleLayerKeydown(e), true);
    assert.equal(clicks, 1);
    assert.ok(e.prevented >= 1);
    e = { ...esc(), target: open, altKey: true };
    assert.equal(handleLayerKeydown(e), false, 'a modified Escape is not the popover\'s');
    // A modal from elsewhere (the palette): the popover stands down entirely.
    modalEl = node('palette');
    modalEl.closest = () => null;
    e = { ...esc(), target: open };
    assert.equal(handleLayerKeydown(e), false);
    assert.equal(clicks, 1);
    assert.equal(topLayer(), null, 'off the stack under a modal');
    modalEl = null;
    cell.focus(); // the close repaints: the popover and its controls are gone
    popOpen = false;
    assert.equal(handleLayerKeydown({ ...esc(), target: cell }), false);
    assert.equal(topLayer(), null, 'closed: off the stack');
  } finally { unwatch(); }
});

test('A1: fit.js keeps no Tab or Escape branch of its own and joins the stack at init', () => {
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'screens', 'event-calendar', 'fit.js'), 'utf8');
  const onKey = src.slice(src.indexOf('function _onKey'), src.indexOf('function _onPointer'));
  assert.doesNotMatch(onKey, /'Tab'|'Escape'/);
  assert.match(src, /watchLayer\(calPopLayer\(\)\)/);
});

// B2 · ruling R71: the stack keeps its own capture listener on document. Every
// other capture-phase keydown listener in the renderer is named here with the
// reason it cannot act on Escape or Tab ahead of the stack while a stack
// layer is on top.
test('R71: every other capture-phase keydown listener is listed, with why it cannot beat the stack', () => {
  const fs = require('node:fs');
  const ROOT = path.join(__dirname, '..');
  const LISTED = {
    'renderer/social/components/glass-pilot-controls.js': 'different key: Enter and Space press feedback only',
    'renderer/social/components/glass-pilot-motion.js': 'different key: notes the opener of an Enter or Space press only',
    'renderer/social/components/kit-seg-carry.js': 'different key: Enter and Space only',
    'renderer/social/components/liquid-indicator.js': 'only samples: marks a tab list pending for its own keys; never prevents or stops',
    'renderer/social/components/materialize.js': 'different key: the press response to Enter and Space (passive)',
    'renderer/social/components/pane-split.js': 'different key: the ⌥⌘S toggle, and arrows, Home, End and Enter on a split handle',
    'renderer/social/components/popover.js': 'different key: I, Enter and Space on a focused press-only popover trigger (data-pop-press) open its card; otherwise it only samples (notes the input kind, hides a tooltip); never Escape or Tab',
    'renderer/social/core/vm-cache.js': 'only samples: bumps the data epoch on Enter, Space and ⌘ chords',
    'renderer/social/layout/chrome-actions.js': 'different key: the sidebar\'s arrows, Home and End',
    'renderer/social/layout/sidebar-rail.js': 'stands down: Escape closes the rail\'s flyout only while no layer is above that group (layerAbove)',
    'renderer/social/overlays/drop/index.js': 'stands down: Escape closes the drop sheet only while no layer is above it (layerAbove)',
    'renderer/social/overlays/event-sheet/handlers.js': 'stands down: while the confirm slot holds a live backdrop (the confirm and the keep sheet both mount there)',
    'renderer/social/screens/event-calendar/fit.js': 'only samples: inputStart notes the time, the pointer target and whether a modal from elsewhere is open',
    'renderer/social/screens/explore/handlers.js': 'stands down: Escape closes the question bar\'s popovers only while no layer is above the chassis (layerAbove)',
    'renderer/social/screens/files/index.js': 'stands down: Escape closes the slot picker only while no layer is above it (layerAbove); ⌘F is a different key',
    'renderer/social/screens/music/pitching/handlers.js': 'stands down: Escape closes the row menu only while no layer is above it (layerAbove)',
    'renderer/social/screens/present/index.js': 'stands down: Escape leaves Present only while no layer is above the stage (layerAbove)',
    'renderer/social/screens/today/handlers.js': 'stands down: Escape closes the goal sheet only while no layer is above it (layerAbove)',
    'renderer/social/screens/settings/pages/calendars.js': 'stands down: Escape cancels a draft field only while no layer is above that field (layerAbove)',
    'renderer/social/screens/settings/personas.js': 'stands down: Escape cancels a persona field only while no layer is above that field (layerAbove)',
  };
  // The scan: every addEventListener('keydown', …) whose call ends `, true)`
  // or carries `capture: true`, with balanced parentheses.
  const found = new Set();
  const walk = (rel) => {
    const abs = path.join(ROOT, rel);
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}/${ent.name}`;
      if (ent.isDirectory()) { if (!r.startsWith('renderer/social/capture-panel')) walk(r); continue; }
      if (!ent.name.endsWith('.js')) continue;
      const s = fs.readFileSync(path.join(ROOT, r), 'utf8');
      const re = /addEventListener\(\s*['"]keydown['"]/g;
      let m;
      while ((m = re.exec(s))) {
        let depth = 0; let end = s.length;
        for (let k = s.indexOf('(', m.index); k < s.length; k += 1) {
          if (s[k] === '(') depth += 1;
          else if (s[k] === ')') { depth -= 1; if (depth === 0) { end = k; break; } }
        }
        const call = s.slice(m.index, end + 1);
        if (/,\s*true\s*\)$/.test(call) || /capture\s*:\s*true/.test(call.slice(-60))) found.add(r);
      }
    }
  };
  walk('renderer/social');
  found.delete('renderer/social/core/focus-layers.js');
  assert.deepEqual([...found].sort(), Object.keys(LISTED).sort(), 'a capture-phase keydown listener the list does not name (or a stale entry)');
  for (const [file, why] of Object.entries(LISTED)) {
    assert.match(why, /^(different key|only samples|stands down): /, `${file}: the reason names its kind`);
    if (!why.startsWith('stands down')) continue;
    const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
    if (why.includes('(layerAbove)')) assert.match(src, /layerAbove\(/, `${file} calls layerAbove`);
    else assert.match(src, /sa-confirm-backdrop:not\(\.is-out\)/, `${file} reads the live confirm backdrop`);
  }
});

test('R71: layerAbove says when a layer that is not the caller\'s own surface is on top', () => {
  const { btnA, A, a1, B, b1 } = world();
  assert.equal(FL.layerAbove(a1), false, 'an empty stack: nothing above');
  pushLayer({ root: A, onClose: () => {} });
  assert.equal(FL.layerAbove(A), false, 'the caller\'s own surface is the top layer');
  assert.equal(FL.layerAbove(a1), false, 'a node inside the top layer');
  const page = A.parent;
  assert.equal(FL.layerAbove(page), false, 'a surface holding the top layer (its own popover)');
  pushLayer({ root: B, opener: btnA, onClose: () => {}, rank: FL.LAYER_RANK.confirm });
  assert.equal(FL.layerAbove(a1), true, 'a confirm over the surface');
  assert.equal(FL.layerAbove(b1), false);
  assert.equal(FL.layerAbove(null), true, 'no surface named, a layer up');
});

// B3: the chrome's old Escape ladder always closed the search field first.
test('the chrome popovers: Escape closes the search field first, whatever order they opened in', async () => {
  const chrome = await import(pathToFileURL(path.join(SOCIAL, 'layout', 'chrome-actions.js')).href);
  const ids = {};
  for (const id of ['searchcap', 'searchbtn', 'wsmenu', 'wsbtn', 'apbtn']) ids[id] = node(id);
  ids.searchcap.dataset = {};
  ids.wsmenu.setAttribute('hidden', '');
  ids.wsmenu.removeAttribute = function removeAttribute(a) { delete this.attrs[a]; };
  doc.documentElement = {};
  doc.querySelector = (sel) => ids[String(sel).replace('#chrome #', '')] || null;
  doc.getElementById = (id) => ids[id] || null;
  const unwatch = FL.watchLayer(chrome.chromePopsLayer());
  try {
    // The search field opens first, then the workspace menu.
    ids.searchcap.dataset.open = '1';
    handleLayerKeydown(key('a')); // a keypress between the two: the stack syncs
    ids.wsmenu.removeAttribute('hidden');
    let e = esc();
    assert.equal(handleLayerKeydown(e), true);
    assert.ok(e.stopped >= 1, 'consumed before app.js\'s ladder');
    assert.equal(ids.searchcap.dataset.open, undefined, 'the search field closed first');
    assert.equal(ids.wsmenu.hasAttribute('hidden'), false, 'the menu is still open');
    assert.equal(focused, ids.searchbtn);
    handleLayerKeydown(esc());
    assert.equal(ids.wsmenu.hasAttribute('hidden'), true, 'then the menu');
    assert.equal(focused, ids.wsbtn);
    e = esc();
    assert.equal(handleLayerKeydown(e), false, 'nothing open: Escape goes on to app.js');
    assert.equal(e.prevented + e.stopped, 0);
  } finally { unwatch(); }
  const src = require('node:fs').readFileSync(path.join(SOCIAL, 'layout', 'chrome-actions.js'), 'utf8');
  assert.equal((src.match(/watchLayer\(/g) || []).length, 1, 'one layer for the three popovers');
});

// B3: the event sheet's Escape stands down for a LIVE confirm only; a backdrop
// on its way out (is-out) has given up the key, as app.js's guard says.
test('the event sheet stands down for a live confirm, not for one on its way out', async () => {
  const sheetKeys = await import(pathToFileURL(path.join(SOCIAL, 'overlays', 'event-sheet', 'handlers.js')).href);
  const backdrop = { out: false };
  doc.querySelector = (sel) => {
    if (sel === '.evs-sheet') return {};
    if (String(sel).includes('.sa-confirm-backdrop')) {
      if (backdrop.out && String(sel).includes(':not(.is-out)')) return null;
      return backdrop;
    }
    return null;
  };
  const ctx = { eventSheet: { menuOpen: true, view: 'sheet' }, _render: () => {} };
  sheetKeys.bindSheetKeys(() => ctx);
  const onKey = doc.listeners.find((l) => l.type === 'keydown' && l.capture).fn;
  onKey(esc());
  assert.equal(ctx.eventSheet.menuOpen, true, 'a live confirm owns the Escape');
  backdrop.out = true;
  const e = esc();
  onKey(e);
  assert.equal(ctx.eventSheet.menuOpen, false, 'a confirm on its way out does not');
  assert.ok(e.stopped >= 1);
});
