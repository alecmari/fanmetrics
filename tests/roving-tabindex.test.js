'use strict';

// tests/roving-tabindex.test.js — W-INT-6 (docs/v5-redesign/INTERACTION-SPEC.md
// §5.2, §7 W-INT-6, §9 Wave Verification Item #6): the roving-tabindex
// dense-grid mitigation for `[data-inspect]` chart points, BUILT (not cited)
// this unit — the spec's own correction is that no such pattern existed
// before W-INT-6 (app.js's E-10 calendar-grid arrow-nav is native-button
// arrow-nav, a DIFFERENT mechanism this module deliberately does not touch).
//
// Covers:
//   1. rovingGroupAttr()/rovingItemAttrs() — pure markup helpers.
//   2. nextRovingIndex() — the pure index math: steps, clamps at both ends
//      (never wraps — matches lens.js's stepLens() no-wrap posture), honest
//      fallback for an empty group / an out-of-range starting index.
//   3. applyRovingTabindex() — the DOM-facing half, driven against a minimal
//      hand-rolled FakeElement shim (no jsdom in this repo — mirrors
//      tests/islands.test.js's / tests/scope-brush.test.js's identical
//      shim posture): exactly one [data-inspect] member is tabindex="0" at
//      a time, defensive on malformed input.
//   4. initRovingTabindex() — the delegated ArrowLeft/ArrowRight keydown
//      listener: idempotent registration, moves focus between
//      [data-inspect] siblings inside the SAME [data-roving-group], never
//      wraps past either end, ignores keys when focus isn't on a roving
//      member or there's no enclosing group (so E-10's calendar grid and
//      the Lens's own state.lens arrow-step branch in app.js are never
//      double-fired for the same keypress — mutual exclusivity by
//      construction, not by this test simulating app.js's full listener).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadRoving() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'core', 'roving-tabindex.js')
    + '?bust=' + Math.random()
  );
}

// ---------------------------------------------------------------------------
// Minimal DOM shim — just enough Element/Document surface for this module:
// querySelectorAll('[data-inspect]'), setAttribute, hasAttribute, closest,
// dataset, and a document-level keydown listener the test drives directly.
// ---------------------------------------------------------------------------

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
  }

  hasAttribute(name) {
    return this._attrs.has(name);
  }

  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }

  setAttribute(name, value) {
    this._attrs.set(name, String(value));
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  closest(selector) {
    // Only the exact selector shape this module uses: '[data-roving-group]'.
    let node = this;
    while (node) {
      if (selector === '[data-roving-group]' && node._attrs.has('data-roving-group')) return node;
      node = node.parentNode || null;
    }
    return null;
  }

  // Recursive querySelectorAll supporting only '[data-inspect]', matching
  // document order (depth-first), exactly what this module needs.
  querySelectorAll(selector) {
    if (selector !== '[data-inspect]') throw new Error(`unsupported selector in shim: ${selector}`);
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child._attrs.has('data-inspect')) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  focus() {
    this._focused = true;
  }
}

function makeHit(attrs = {}) {
  return new FakeElement('circle', { 'data-inspect': '', class: 'chart-hit', ...attrs });
}

function makeGroup(hits) {
  const group = new FakeElement('div', { 'data-roving-group': '' });
  for (const h of hits) group.appendChild(h);
  return group;
}

function makeDocumentStub(activeElement) {
  const listeners = {};
  return {
    doc: {
      addEventListener(type, handler) {
        (listeners[type] = listeners[type] || []).push(handler);
      },
      get activeElement() {
        return activeElement.current;
      },
    },
    listeners,
  };
}

function fire(listeners, type, ev) {
  for (const fn of (listeners[type] || [])) fn(ev);
}

// ---------------------------------------------------------------------------
// 1. Pure markup helpers.
// ---------------------------------------------------------------------------

test('rovingGroupAttr(): returns the bare data-roving-group marker', async () => {
  const { rovingGroupAttr } = await loadRoving();
  assert.strictEqual(rovingGroupAttr(), ' data-roving-group');
});

test('rovingItemAttrs(true): tabindex=0 + role=button (the single active member)', async () => {
  const { rovingItemAttrs } = await loadRoving();
  assert.strictEqual(rovingItemAttrs(true), ' role="button" tabindex="0"');
});

test('rovingItemAttrs(false): tabindex=-1 + role=button (a non-active member — focusable via .focus(), never via sequential Tab)', async () => {
  const { rovingItemAttrs } = await loadRoving();
  assert.strictEqual(rovingItemAttrs(false), ' role="button" tabindex="-1"');
});

// ---------------------------------------------------------------------------
// 2. nextRovingIndex — pure index math.
// ---------------------------------------------------------------------------

test('nextRovingIndex: steps forward/backward within bounds', async () => {
  const { nextRovingIndex } = await loadRoving();
  assert.strictEqual(nextRovingIndex(5, 2, 1), 3);
  assert.strictEqual(nextRovingIndex(5, 2, -1), 1);
});

test('nextRovingIndex: clamps at the LAST index — never wraps to 0', async () => {
  const { nextRovingIndex } = await loadRoving();
  assert.strictEqual(nextRovingIndex(3, 2, 1), 2, 'ArrowRight past the last point is a no-op, not a wrap');
});

test('nextRovingIndex: clamps at the FIRST index — never wraps to the end', async () => {
  const { nextRovingIndex } = await loadRoving();
  assert.strictEqual(nextRovingIndex(3, 0, -1), 0, 'ArrowLeft past the first point is a no-op, not a wrap');
});

test('nextRovingIndex: an empty group (count=0) returns -1 — never a fabricated in-range index', async () => {
  const { nextRovingIndex } = await loadRoving();
  assert.strictEqual(nextRovingIndex(0, 0, 1), -1);
});

test('nextRovingIndex: an out-of-range starting index falls back to 0 before stepping', async () => {
  const { nextRovingIndex } = await loadRoving();
  assert.strictEqual(nextRovingIndex(4, -5, 1), 1, 'falls back to 0, then steps +1');
  assert.strictEqual(nextRovingIndex(4, 99, -1), 0, 'falls back to 0, then steps -1 is clamped at the first index (no-op past the start)');
});

// ---------------------------------------------------------------------------
// 3. applyRovingTabindex — the DOM-facing half.
// ---------------------------------------------------------------------------

test('applyRovingTabindex: exactly one [data-inspect] member is tabindex=0, the rest are -1', async () => {
  const { applyRovingTabindex } = await loadRoving();
  const hits = [makeHit(), makeHit(), makeHit()];
  const group = makeGroup(hits);
  applyRovingTabindex(group, hits[1]);
  assert.strictEqual(hits[0].getAttribute('tabindex'), '-1');
  assert.strictEqual(hits[1].getAttribute('tabindex'), '0');
  assert.strictEqual(hits[2].getAttribute('tabindex'), '-1');
});

test('applyRovingTabindex: re-applying with a different active member moves the single 0 stop', async () => {
  const { applyRovingTabindex } = await loadRoving();
  const hits = [makeHit(), makeHit(), makeHit()];
  const group = makeGroup(hits);
  applyRovingTabindex(group, hits[0]);
  applyRovingTabindex(group, hits[2]);
  assert.strictEqual(hits[0].getAttribute('tabindex'), '-1');
  assert.strictEqual(hits[1].getAttribute('tabindex'), '-1');
  assert.strictEqual(hits[2].getAttribute('tabindex'), '0');
});

test('applyRovingTabindex: a null/malformed group never throws', async () => {
  const { applyRovingTabindex } = await loadRoving();
  assert.doesNotThrow(() => applyRovingTabindex(null, null));
  assert.doesNotThrow(() => applyRovingTabindex({}, null));
  assert.doesNotThrow(() => applyRovingTabindex({ querySelectorAll: () => { throw new Error('boom'); } }, null));
});

// ---------------------------------------------------------------------------
// 4. initRovingTabindex — the delegated keydown listener.
// ---------------------------------------------------------------------------

async function withDocument(activeElement, run) {
  const prevDoc = globalThis.document;
  const { doc, listeners } = makeDocumentStub(activeElement);
  globalThis.document = doc;
  try {
    return await run({ doc, listeners });
  } finally {
    globalThis.document = prevDoc;
  }
}

test('initRovingTabindex: ArrowRight moves focus + the active tabindex to the next sibling in the SAME group', async () => {
  const hits = [makeHit(), makeHit(), makeHit()];
  const group = makeGroup(hits);
  const active = { current: hits[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initRovingTabindex, applyRovingTabindex: apply } = await loadRoving();
    apply(group, hits[0]);
    initRovingTabindex();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => { prevented = true; } });
    assert.ok(prevented, 'ArrowRight on a roving member calls preventDefault (mirrors E-10s own posture)');
    assert.strictEqual(hits[0].getAttribute('tabindex'), '-1');
    assert.strictEqual(hits[1].getAttribute('tabindex'), '0');
    assert.strictEqual(hits[2].getAttribute('tabindex'), '-1');
    assert.ok(hits[1]._focused, 'focus() was called on the new active member');
  });
});

test('initRovingTabindex: ArrowLeft moves backward; never wraps past the first member', async () => {
  const hits = [makeHit(), makeHit()];
  const group = makeGroup(hits);
  const active = { current: hits[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initRovingTabindex, applyRovingTabindex: apply } = await loadRoving();
    apply(group, hits[0]);
    initRovingTabindex();
    fire(listeners, 'keydown', { key: 'ArrowLeft', preventDefault: () => {} });
    // Already at index 0 — no-op, no throw, tabindex unchanged.
    assert.strictEqual(hits[0].getAttribute('tabindex'), '0');
    assert.strictEqual(hits[1].getAttribute('tabindex'), '-1');
  });
});

test('initRovingTabindex: a key other than ArrowLeft/ArrowRight is ignored', async () => {
  const hits = [makeHit(), makeHit()];
  const group = makeGroup(hits);
  const active = { current: hits[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initRovingTabindex, applyRovingTabindex: apply } = await loadRoving();
    apply(group, hits[0]);
    initRovingTabindex();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'ArrowDown', preventDefault: () => { prevented = true; } });
    assert.ok(!prevented, 'ArrowDown/other keys are not intercepted — E-10s own grid-nav owns those');
  });
});

test('initRovingTabindex: focus outside any [data-inspect] element is a no-op (never throws)', async () => {
  const plain = new FakeElement('div', {});
  const active = { current: plain };
  await withDocument(active, async ({ listeners }) => {
    const { initRovingTabindex } = await loadRoving();
    initRovingTabindex();
    assert.doesNotThrow(() => fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => {} }));
  });
});

test('initRovingTabindex: a [data-inspect] element with no [data-roving-group] ancestor is a no-op (never throws)', async () => {
  const hit = makeHit(); // no group parent
  const active = { current: hit };
  await withDocument(active, async ({ listeners }) => {
    const { initRovingTabindex } = await loadRoving();
    initRovingTabindex();
    assert.doesNotThrow(() => fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => {} }));
  });
});

test('initRovingTabindex: idempotent — calling it twice registers exactly one keydown listener', async () => {
  const hits = [makeHit(), makeHit()];
  const group = makeGroup(hits);
  const active = { current: hits[0] };
  await withDocument(active, async ({ listeners, doc }) => {
    const { initRovingTabindex, applyRovingTabindex: apply } = await loadRoving();
    apply(group, hits[0]);
    initRovingTabindex();
    initRovingTabindex();
    initRovingTabindex();
    // A single ArrowRight must move focus exactly ONE step, not N steps —
    // if the listener were registered 3x, tabindex=0 would land on index 3
    // (out of range / a no-op past the second call) instead of index 1.
    fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => {} });
    assert.strictEqual(hits[1].getAttribute('tabindex'), '0');
    assert.strictEqual((listeners.keydown || []).length, 1, 'exactly one keydown handler registered across 3 init calls');
  });
});
