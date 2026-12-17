'use strict';

// glass-pilot-motion.test.js — the batch reconciler of
// components/glass-pilot-motion.js, driven through its __motionTest seam with
// SYNTHETIC mutation records over the hand-rolled DOM in
// tests/helpers/glass-pilot-dom.js (the repo has no jsdom). Timers are mocked
// so the 200 ms ghost lifetime is deterministic.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { FakeDocument, h, setGlobals } = require('./helpers/glass-pilot-dom');

const MOTION_URL = 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'glass-pilot-motion.js');

let doc;
let restoreGlobals;
let M; // module
let T; // __motionTest

test.before(async () => {
  M = await import(MOTION_URL);
  T = M.__motionTest;
});

test.beforeEach((t) => {
  doc = new FakeDocument();
  restoreGlobals = setGlobals({
    document: doc,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ backgroundColor: 'rgb(0, 0, 0)', backdropFilter: 'none' }),
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  M.stopPilotMotion(); // clears lastBox / visible / stray ghosts from the previous test
  T.setGhostSheet({}); // stands in for the idle-built CSSStyleSheet copy
});

test.afterEach((t) => {
  M.stopPilotMotion();
  t.mock.timers.reset();
  restoreGlobals();
});

const childList = (added = [], removed = []) => ({ type: 'childList', addedNodes: added, removedNodes: removed });
const attr = (target, attributeName = 'hidden') => ({ type: 'attributes', target, attributeName });
const geo = (r) => ({ left: r.left, top: r.top, width: r.width, height: r.height });
// A ghost is a `.lgp-ghost-host` on <body> whose closed shadow root holds the
// clone (2026-10-08 review: a light-DOM clone was found by the dialog focus
// traps). `ghostClone(h)` reaches through the test DOM's `_shadow` handle.
const ghosts = () => doc.body.querySelectorAll('.lgp-ghost-host');
const ghostClone = (host) => host._shadow && host._shadow.childNodes[0];
const menu = (id = 'acctmenu') => h(doc, 'div', { id }, [h(doc, 'div', { class: 'row' })]);

/** Mount a shown surface and run its open through the reconciler. */
function open(el) {
  doc.body.appendChild(el);
  T.onMutations([childList([el])]);
}

/* ── keyOf ───────────────────────────────────────────────────────────────── */

test('keyOf: id first, else first class, else tag name', () => {
  assert.equal(T.keyOf(h(doc, 'div', { id: 'acctmenu', class: 'a b' })), 'acctmenu');
  assert.equal(T.keyOf(h(doc, 'div', { class: 'hlp-modal  is-open' })), 'hlp-modal');
  assert.equal(T.keyOf(h(doc, 'section')), 'SECTION');
  assert.equal(T.keyOf(h(doc, 'section', { class: '' })), 'SECTION');
});

/* ── originFor ───────────────────────────────────────────────────────────── */

test('originFor: no opener grows from the top centre', () => {
  assert.deepEqual(T.originFor({ left: 40, top: 40, width: 200, height: 100 }, null), { x: 100, y: 0 });
});

test('originFor: the opener centre, relative to the surface', () => {
  const rect = { left: 100, top: 100, width: 200, height: 120 };
  const from = { left: 140, top: 130, width: 20, height: 20 }; // centre (150, 140)
  assert.deepEqual(T.originFor(rect, from), { x: 50, y: 40 });
});

test('originFor: clamps an opener outside the surface to its edges', () => {
  const rect = { left: 100, top: 100, width: 200, height: 120 };
  assert.deepEqual(T.originFor(rect, { left: 0, top: 0, width: 10, height: 10 }), { x: 0, y: 0 });
  assert.deepEqual(T.originFor(rect, { left: 900, top: 900, width: 10, height: 10 }), { x: 200, y: 120 });
  assert.deepEqual(T.originFor(rect, { left: 150, top: 900, width: 10, height: 10 }), { x: 55, y: 120 });
});

/* ── open ────────────────────────────────────────────────────────────────── */

test('a shown surface added to the DOM is an open: tracked, boxed and animated', () => {
  const el = menu();
  el.box = { left: 10, top: 20, width: 180, height: 90 };
  open(el);
  assert.equal(T.isVisible(el), true);
  assert.deepEqual(geo(T.boxFor('acctmenu').rect), el.box);
  assert.ok(el.animateCalls.length >= 1, 'the container itself gets the scale animation');
  assert.equal(el.children[0].animateCalls.length, 1, 'children fade in');
});

test('a fresh opener sets the transform origin and a clamped start scale', () => {
  T.setOpener({ left: 10, top: 10, width: 40, height: 20 });
  const el = menu();
  el.box = { left: 0, top: 0, width: 200, height: 100 };
  open(el);
  const scale = el.animateCalls[0].keyframes[0].scale;
  assert.equal(scale, '0.35 0.25'); // 40/200 and 20/100, both clamped up
  assert.deepEqual(T.boxFor('acctmenu').origin, { x: 30, y: 20 });
  T.setOpener(null);
});

test('a surface added hidden is not an open', () => {
  const el = menu();
  el.hidden = true;
  doc.body.appendChild(el);
  T.onMutations([childList([el])]);
  assert.equal(T.isVisible(el), false);
  assert.equal(el.animateCalls.length, 0);
});

test('a surface nested inside an added wrapper is found', () => {
  const wrap = h(doc, 'div', { class: 'wrap' }, [h(doc, 'div', { class: 'hlp-modal' })]);
  doc.body.appendChild(wrap);
  T.onMutations([childList([wrap])]);
  assert.equal(T.isVisible(wrap.children[0]), true);
});

test('a non-surface node and a text-like node are ignored', () => {
  const plain = h(doc, 'div', { id: 'plain' });
  doc.body.appendChild(plain);
  assert.doesNotThrow(() => T.onMutations([childList([plain, { nodeType: 3 }], [{ nodeType: 3 }])]));
  assert.equal(T.isVisible(plain), false);
});

test('".modal-overlay > .modal" only matches the direct child', () => {
  const direct = h(doc, 'div', { class: 'modal-overlay' }, [h(doc, 'div', { class: 'modal' })]);
  const nested = h(doc, 'div', { class: 'modal-overlay' }, [h(doc, 'div', { class: 'x' }, [h(doc, 'div', { class: 'modal' })])]);
  doc.body.appendChild(direct);
  doc.body.appendChild(nested);
  T.onMutations([childList([direct, nested])]);
  assert.equal(T.isVisible(direct.children[0]), true);
  assert.equal(T.isVisible(nested.children[0].children[0]), false);
});

/* ── re-render vs close ──────────────────────────────────────────────────── */

test('removed and re-added with the same key in one batch while shown is NOT a close', () => {
  const a = menu();
  open(a);
  const before = ghosts().length;
  a.remove();
  const b = menu();
  b.box = { left: 30, top: 30, width: 150, height: 80 };
  doc.body.appendChild(b);
  T.onMutations([childList([], [a]), childList([b])]);
  assert.equal(before, 0);
  assert.equal(ghosts().length, 0, 'no ghost for a re-render');
  assert.equal(b.animateCalls.length, 0, 'and no replayed entrance');
  assert.equal(T.isVisible(b), true);
  assert.equal(T.isVisible(a), false);
  assert.deepEqual(geo(T.boxFor('acctmenu').rect), b.box, 'the exit box follows the fresh node');
});

test('re-render order inside the batch does not matter (added record first)', () => {
  const a = menu();
  open(a);
  a.remove();
  const b = menu();
  doc.body.appendChild(b);
  T.onMutations([childList([b]), childList([], [a])]);
  assert.equal(ghosts().length, 0);
  assert.equal(b.animateCalls.length, 0);
});

test('re-added HIDDEN after being shown: the render closed it, so it exits as a ghost', () => {
  const a = menu();
  open(a);
  a.remove();
  const b = menu();
  b.hidden = true;
  doc.body.appendChild(b);
  T.onMutations([childList([b], [a])]);
  assert.equal(ghosts().length, 1);
});

test('re-added SHOWN after being hidden: the render opened it, so it enters', () => {
  const a = menu();
  a.hidden = true;
  doc.body.appendChild(a);
  T.onMutations([childList([a])]);
  a.remove();
  const b = menu();
  doc.body.appendChild(b);
  T.onMutations([childList([b], [a])]);
  assert.equal(T.isVisible(b), true);
  assert.ok(b.animateCalls.length >= 1);
  assert.equal(ghosts().length, 0);
});

/* ── close: ghosts ───────────────────────────────────────────────────────── */

test('a shown surface removed alone leaves exactly one ghost, gone after ~200ms', (t) => {
  const a = menu();
  a.box = { left: 5, top: 6, width: 160, height: 70 };
  open(a);
  a.remove();
  T.onMutations([childList([], [a])]);
  const g = ghosts();
  assert.equal(g.length, 1);
  const c = ghostClone(g[0]);
  assert.equal(c.id, 'acctmenu', 'the clone keeps its id (styling) inside the shadow root');
  assert.equal(g[0].getAttribute('aria-hidden'), 'true');
  assert.equal(g[0].hasAttribute('inert'), true);
  assert.equal(c.hidden, false);
  assert.equal(c.style.left, '5px');
  assert.equal(c.style.width, '160px');
  assert.equal(T.isVisible(a), false);
  assert.equal(T.boxFor('acctmenu'), undefined);

  t.mock.timers.tick(150);
  assert.equal(ghosts().length, 1, 'still exiting at 150ms');
  t.mock.timers.tick(60);
  assert.equal(ghosts().length, 0, 'removed by ~200ms');
});

test('a surface that was never shown leaves no ghost when removed', () => {
  const a = menu();
  a.hidden = true;
  doc.body.appendChild(a);
  T.onMutations([childList([a])]);
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 0);
});

test('a surface playing its own exit (.is-closing) gets no ghost', () => {
  const a = menu();
  open(a);
  a.classList.add('is-closing');
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 0);
});

test('the Instant motion profile shows and hides in one step: no animation, no ghost', () => {
  doc.documentElement.setAttribute('data-motion', 'instant');
  const a = menu();
  open(a);
  assert.equal(a.animateCalls.length, 0);
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 0);
});

test('reduced motion keeps a short fade: ghost lives ~160ms and has no scale animation', (t) => {
  doc.documentElement.setAttribute('data-motion', 'reduced');
  const a = menu();
  open(a);
  assert.equal(a.animateCalls.length, 0, 'no travel');
  assert.equal(a.children[0].animateCalls.length, 1, 'children fade');
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 1);
  assert.equal(ghosts()[0].animateCalls.length, 0);
  t.mock.timers.tick(165);
  assert.equal(ghosts().length, 0);
});

test('a ghost\'s own removal (and its append) never spawns another ghost', (t) => {
  const a = menu();
  open(a);
  a.remove();
  T.onMutations([childList([], [a])]);
  const [g] = ghosts();
  assert.ok(g);
  // The append of the ghost is itself observed...
  const exitCalls = g.animateCalls.length; // its own exit scale
  T.onMutations([childList([g])]);
  assert.equal(g.animateCalls.length, exitCalls, 'a ghost is not "entered"');
  // ...and so is its removal when the timer fires.
  t.mock.timers.tick(210);
  assert.equal(ghosts().length, 0);
  T.onMutations([childList([], [g])]);
  assert.equal(ghosts().length, 0, 'no chain of ghosts');
});

test('a surface nested inside a ghost is also ignored', () => {
  const a = h(doc, 'div', { class: 'lgp-ghost' }, [h(doc, 'div', { class: 'hlp-modal' })]);
  doc.body.appendChild(a);
  T.onMutations([childList([a])]);
  assert.equal(T.isVisible(a.children[0]), false);
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 0);
});

/* ── attribute toggles ───────────────────────────────────────────────────── */

test('a node added hidden then un-hidden via an attribute record is an open', () => {
  const a = menu();
  a.hidden = true;
  doc.body.appendChild(a);
  T.onMutations([childList([a])]);
  assert.equal(T.isVisible(a), false);
  a.hidden = false;
  T.onMutations([attr(a)]);
  assert.equal(T.isVisible(a), true);
  assert.ok(a.animateCalls.length >= 1);
});

test('hiding a shown surface in place via an attribute record leaves a ghost', () => {
  const a = menu();
  open(a);
  a.hidden = true;
  a.laidOut = false;
  T.onMutations([attr(a)]);
  assert.equal(ghosts().length, 1);
  assert.equal(T.isVisible(a), false);
});

test('an attribute record on a surface that is already tracked and still shown does nothing', () => {
  const a = menu();
  open(a);
  const calls = a.animateCalls.length;
  T.onMutations([attr(a, 'class')]);
  assert.equal(a.animateCalls.length, calls);
  assert.equal(ghosts().length, 0);
});

test('attribute records on disconnected nodes, non-surfaces and ghosts are ignored', () => {
  const loose = menu();
  const plain = h(doc, 'div', { id: 'plain' });
  doc.body.appendChild(plain);
  const g = h(doc, 'div', { id: 'acctmenu', class: 'lgp-ghost' });
  doc.body.appendChild(g);
  assert.doesNotThrow(() => T.onMutations([attr(loose), attr(plain), attr(g), { type: 'attributes', target: {} }]));
  assert.equal(T.isVisible(loose), false);
  assert.equal(T.isVisible(g), false);
});

test('a surface shown through a [hidden] ancestor is not shown', () => {
  const wrap = h(doc, 'div', { hidden: '' }, [menu()]);
  doc.body.appendChild(wrap);
  T.onMutations([childList([wrap])]);
  assert.equal(T.isVisible(wrap.children[0]), false);
});

test('a surface with no layout (display:none) is not shown', () => {
  const a = menu();
  a.laidOut = false;
  doc.body.appendChild(a);
  T.onMutations([childList([a])]);
  assert.equal(T.isVisible(a), false);
});

test('an empty batch and a batch of irrelevant records are no-ops', () => {
  assert.doesNotThrow(() => T.onMutations([]));
  assert.doesNotThrow(() => T.onMutations([childList([], [])]));
  assert.equal(ghosts().length, 0);
});

test('a zero-size surface is tracked as open but does not animate', () => {
  const a = menu();
  a.box = { left: 0, top: 0, width: 1, height: 1 };
  open(a);
  assert.equal(T.isVisible(a), true);
  assert.equal(a.animateCalls.length, 0);
  assert.equal(T.boxFor('acctmenu'), undefined);
});

/* ── lifecycle + css ─────────────────────────────────────────────────────── */

test('stopPilotMotion clears tracked surfaces and any stray ghost', () => {
  const a = menu();
  open(a);
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 1);
  M.stopPilotMotion();
  assert.equal(ghosts().length, 0);
  assert.equal(T.boxFor('acctmenu'), undefined);
});

test('startPilotMotion without a MutationObserver global is a safe no-op', () => {
  assert.equal(typeof globalThis.MutationObserver, 'undefined');
  assert.doesNotThrow(() => M.startPilotMotion());
});

test('MOTION_CSS scopes every rule to the pilot attribute except the .lgp-ghost helpers', () => {
  const rules = M.MOTION_CSS.split('}').map((r) => r.trim()).filter(Boolean);
  assert.ok(rules.length >= 2);
  for (const rule of rules) {
    const sel = rule.slice(0, rule.indexOf('{')).trim();
    if (sel.startsWith('.lgp-ghost')) continue;
    for (const part of sel.split(/,\s*(?=html\[)/)) {
      assert.ok(part.trim().startsWith('html[data-glass-pilot="on"]'), 'unscoped: ' + part);
    }
  }
});


/* ── ghosts are unreachable by document queries (review finding #1) ─────── */

test('a closing ghost cannot be found by its id or class from the document', () => {
  const a = menu('acctmenu');
  a.className = 'pop hlp-modal';
  open(a);
  a.remove();
  T.onMutations([childList([], [a])]);
  const hosts = ghosts();
  assert.equal(hosts.length, 1, 'one ghost host');
  assert.equal(doc.body.querySelectorAll('#acctmenu').length, 0, 'no #acctmenu reachable');
  assert.equal(doc.body.querySelectorAll('.hlp-modal').length, 0, 'no .hlp-modal reachable');
  const clone = ghostClone(hosts[0]);
  assert.ok(clone && clone.classList.contains('lgp-ghost'), 'the clone lives in the shadow root');
  assert.equal(hosts[0].getAttribute('aria-hidden'), 'true');
  assert.ok(hosts[0].hasAttribute('inert'));
});

test('no stylesheet copy yet: the surface closes without a ghost', () => {
  T.setGhostSheet(null);
  const a = menu();
  open(a);
  a.remove();
  T.onMutations([childList([], [a])]);
  assert.equal(ghosts().length, 0);
});

test('rewriteSelector maps html-keyed rules onto the ghost host', () => {
  assert.equal(T.rewriteSelector('html[data-mode="dark"] .cpill'), ':host([data-mode="dark"]) .cpill');
  assert.equal(T.rewriteSelector('html[data-mode="dark"][data-tone="midnight"] .x, .y'), ':host([data-mode="dark"][data-tone="midnight"]) .x, .y');
  assert.equal(T.rewriteSelector('html .a'), ':host .a');
  assert.equal(T.rewriteSelector('.html-thing .c'), '.html-thing .c');
});
