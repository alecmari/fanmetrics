'use strict';

// tests/scope-brush.test.js — W-INT-3 (docs/v5-redesign/INTERACTION-SPEC.md
// §2 VERB 4 SCOPE, §7 W-INT-3).
//
// Proves components/scope-brush.js's drag-to-commit contract with a minimal
// hand-rolled DOM shim (no jsdom dependency in this repo — see
// tests/islands.test.js's identical FakeElement posture, which this test
// borrows the shape of). Covers:
//   1. scopeBrushAttrs(): pure markup helper, escapes its inputs.
//   2. A real drag (pointerdown -> pointermove -> pointerup) past the
//      MIN_DRAG_PX threshold commits EXACTLY ONE synthesized
//      data-action="scope-set" click with the resolved data-start/data-end —
//      "brush geometry -> window math."
//   3. A short drag (below the threshold) reads as a click, not a drag — no
//      commit fires (the click-vs-drag no-op guard).
//   4. Reversed drag direction (right-to-left) still produces a well-ordered
//      start<=end pair.
//   5. initScopeBrush() is idempotent (registers its listeners exactly once).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadScopeBrush() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'scope-brush.js')
    + '?bust=' + Math.random()
  );
}

// ---------------------------------------------------------------------------
// Minimal DOM shim — just enough Element/Document surface for
// scope-brush.js: closest/classList/dataset, getBoundingClientRect,
// viewBox.baseVal, getAttribute/setAttribute, createElementNS/createElement,
// appendChild/removeChild, and a document-level capture-phase
// addEventListener the test drives directly (no real event loop needed —
// we call the registered handlers ourselves, mirroring how
// tests/islands.test.js drives harvestIslands/adoptIslands directly rather
// than simulating a real render pass).
// ---------------------------------------------------------------------------

function _camelToDash(s) {
  return s.replace(/([A-Z])/g, '-$1').toLowerCase();
}

class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag;
    this._attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentNode = null;
    this.classList = {
      _set: new Set(),
      contains: (cls) => this.classList._set.has(cls) || this._attrs.get('class') === cls,
      add: (cls) => this.classList._set.add(cls),
    };
    this.style = {};
    this.dataset = new Proxy({}, {
      get: (_t, prop) => {
        const key = 'data-' + _camelToDash(String(prop));
        return this._attrs.has(key) ? this._attrs.get(key) : undefined;
      },
      set: (_t, prop, val) => { this._attrs.set('data-' + _camelToDash(String(prop)), val); return true; },
    });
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

  removeChild(child) {
    const i = this.children.indexOf(child);
    if (i >= 0) this.children.splice(i, 1);
    child.parentNode = null;
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  closest(selector) {
    // Only the exact selector shapes scope-brush.js uses: '[data-scope-brush]'.
    let node = this;
    while (node) {
      if (selector === '[data-scope-brush]' && node._attrs.has('data-scope-brush')) return node;
      node = node.parentNode || null;
    }
    return null;
  }

  getBoundingClientRect() {
    return this._rect || { left: 0, top: 0, width: 1120, height: 220 };
  }

  click() {
    if (this._onClick) this._onClick();
  }
}

class FakeSvgElement extends FakeElement {
  constructor(attrs = {}) {
    super('svg', { class: 'linechart', ...attrs });
    this.viewBox = { baseVal: { width: 1120, height: 220 } };
    this._rect = { left: 0, top: 0, width: 1120, height: 220 };
  }
}

function makeChartWrapper({ dates, action = 'scope-set' } = {}) {
  const wrapper = new FakeElement('div', {
    'data-scope-brush': '1',
    'data-scope-dates': JSON.stringify(dates || []),
    'data-scope-action': action,
  });
  const svg = new FakeSvgElement({
    'data-pad-l': '56',
    'data-pad-r': '24',
    'data-pad-t': '28',
    'data-pad-b': '38',
  });
  wrapper.appendChild(svg);
  return { wrapper, svg };
}

// A minimal `document` global sufficient for scope-brush.js's module-level
// `document.*` calls. Captures registered listeners so the test can invoke
// them directly (pointerdown/pointermove/pointerup), and captures the
// synthesized commit <button> so assertions can read its data-* attrs.
function makeDocumentStub() {
  const listeners = {};
  const body = new FakeElement('body', {});
  const createdButtons = [];
  const doc = {
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] || []).push(handler);
    },
    createElementNS: (_ns, tag) => new FakeElement(tag, {}),
    createElement: (tag) => {
      const btn = new FakeElement(tag, {});
      btn.type = null;
      createdButtons.push(btn);
      return btn;
    },
    body,
  };
  return { doc, listeners, body, createdButtons };
}

function fire(listeners, type, ev) {
  for (const fn of (listeners[type] || [])) fn(ev);
}

// ---------------------------------------------------------------------------
// scopeBrushAttrs — pure markup helper.
// ---------------------------------------------------------------------------

test('scopeBrushAttrs: renders data-scope-brush + a JSON date array + the caller action, escaping content', async () => {
  const { scopeBrushAttrs } = await loadScopeBrush();
  const html = scopeBrushAttrs(['2026-01-01', '2026-01-02'], { action: 'explore-set-scope' });
  assert.match(html, /data-scope-brush="1"/);
  assert.match(html, /data-scope-action="explore-set-scope"/);
  assert.match(html, /data-scope-dates="[^"]*2026-01-01/);
});

test('scopeBrushAttrs: non-string entries are dropped, never crash JSON.stringify', async () => {
  const { scopeBrushAttrs } = await loadScopeBrush();
  const html = scopeBrushAttrs(['2026-01-01', 42, null, '2026-01-02']);
  assert.match(html, /data-scope-dates="[^"]*2026-01-01.*2026-01-02/);
});

test('scopeBrushAttrs: defaults the action to scope-set and tolerates a non-array', async () => {
  const { scopeBrushAttrs } = await loadScopeBrush();
  const html = scopeBrushAttrs(null);
  assert.match(html, /data-scope-action="scope-set"/);
  assert.match(html, /data-scope-dates="%5B%5D"|data-scope-dates="\[\]"/);
});

// ---------------------------------------------------------------------------
// initScopeBrush + drag -> commit, driven via the DOM shim.
// ---------------------------------------------------------------------------

async function withDocument(run) {
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const { doc, listeners, body, createdButtons } = makeDocumentStub();
  globalThis.document = doc;
  globalThis.window = { matchMedia: () => ({ matches: false }) }; // reduced-motion off
  try {
    return await run({ doc, listeners, body, createdButtons });
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
  }
}

test('initScopeBrush: a real drag past MIN_DRAG_PX commits exactly one scope-set click with resolved dates', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const dates = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'];
    const { wrapper, svg } = makeChartWrapper({ dates });

    // Drag from x=200 (near the left of the plot area, padL=56..1096-24) to
    // x=800 (further right) — a real drag, well past MIN_DRAG_PX.
    fire(listeners, 'pointerdown', { target: svg, clientX: 200 });
    fire(listeners, 'pointermove', { target: svg, clientX: 500 });
    fire(listeners, 'pointerup', { target: svg, clientX: 800 });

    assert.equal(createdButtons.length, 1, 'exactly one synthesized commit button — no thrash, no duplicate commits');
    const btn = createdButtons[0];
    assert.equal(btn.getAttribute('data-action'), 'scope-set');
    const start = btn.getAttribute('data-start');
    const end = btn.getAttribute('data-end');
    assert.ok(dates.includes(start), `data-start must be one of the chart's own plotted dates, got ${start}`);
    assert.ok(dates.includes(end), `data-end must be one of the chart's own plotted dates, got ${end}`);
    assert.ok(start <= end, 'start must not be after end');
    // wrapper itself is untouched by the commit path (the button is separate).
    assert.equal(wrapper.parentNode, null, 'the chart wrapper here has no real DOM parent in this shim — sanity only');
  });
});

test('initScopeBrush: a short drag (below MIN_DRAG_PX) reads as a click, not a drag — no commit', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const dates = ['2026-01-01', '2026-01-02', '2026-01-03'];
    const { svg } = makeChartWrapper({ dates });

    fire(listeners, 'pointerdown', { target: svg, clientX: 400 });
    fire(listeners, 'pointermove', { target: svg, clientX: 401 }); // 1px — below MIN_DRAG_PX
    fire(listeners, 'pointerup', { target: svg, clientX: 402 });

    assert.equal(createdButtons.length, 0, 'a click-sized movement must never commit a scope change');
  });
});

test('initScopeBrush: dragging right-to-left still produces a well-ordered start<=end pair', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const dates = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'];
    const { svg } = makeChartWrapper({ dates });

    fire(listeners, 'pointerdown', { target: svg, clientX: 900 });
    fire(listeners, 'pointermove', { target: svg, clientX: 500 });
    fire(listeners, 'pointerup', { target: svg, clientX: 150 });

    assert.equal(createdButtons.length, 1);
    const btn = createdButtons[0];
    const start = btn.getAttribute('data-start');
    const end = btn.getAttribute('data-end');
    assert.ok(start <= end, 'a right-to-left drag must still commit a well-ordered window, matching windowFromDates()');
  });
});

test('initScopeBrush: no resolvable dates on the wrapper -> honest no-op (no commit)', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const { svg } = makeChartWrapper({ dates: [] }); // an empty/absent date axis

    fire(listeners, 'pointerdown', { target: svg, clientX: 200 });
    fire(listeners, 'pointermove', { target: svg, clientX: 500 });
    fire(listeners, 'pointerup', { target: svg, clientX: 800 });

    assert.equal(createdButtons.length, 0, 'no plotted dates to resolve against -> never guesses a window');
  });
});

test('initScopeBrush: a pointerdown/up outside any [data-scope-brush] wrapper is a no-op', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const bareSvg = new FakeSvgElement({ 'data-pad-l': '56', 'data-pad-r': '24' }); // no wrapper ancestor

    fire(listeners, 'pointerdown', { target: bareSvg, clientX: 200 });
    fire(listeners, 'pointermove', { target: bareSvg, clientX: 500 });
    fire(listeners, 'pointerup', { target: bareSvg, clientX: 800 });

    assert.equal(createdButtons.length, 0);
  });
});

test('initScopeBrush: reduced motion skips the completion-pulse class but still commits the scope (functional behavior unaffected)', async () => {
  const prevDoc = globalThis.document;
  const prevWindow = globalThis.window;
  const { doc, listeners, createdButtons } = makeDocumentStub();
  globalThis.document = doc;
  globalThis.window = { matchMedia: () => ({ matches: true }) }; // prefers-reduced-motion: reduce
  try {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();

    const dates = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05'];
    const { svg } = makeChartWrapper({ dates });

    fire(listeners, 'pointerdown', { target: svg, clientX: 200 });
    fire(listeners, 'pointermove', { target: svg, clientX: 500 });
    fire(listeners, 'pointerup', { target: svg, clientX: 800 });

    // The commit itself (the only functionally load-bearing part) is
    // unaffected — reduced motion only skips the cosmetic completion-pulse
    // CSS class on the drag band, which is torn down immediately after the
    // commit fires (same as every other drag) — so the observable contract
    // this test can assert on is that the commit still happens correctly.
    assert.equal(createdButtons.length, 1, 'reduced motion must not block the scope commit itself');
    assert.equal(svg.children.length, 0, 'the band is torn down after commit exactly as it is in the non-reduced-motion path');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWindow;
  }
});

test('initScopeBrush: idempotent — a second call does not register duplicate listeners (no double-commit)', async () => {
  await withDocument(async ({ listeners, createdButtons }) => {
    const { initScopeBrush } = await loadScopeBrush();
    initScopeBrush();
    initScopeBrush();
    initScopeBrush();

    const dates = ['2026-01-01', '2026-01-02', '2026-01-03'];
    const { svg } = makeChartWrapper({ dates });

    fire(listeners, 'pointerdown', { target: svg, clientX: 200 });
    fire(listeners, 'pointermove', { target: svg, clientX: 500 });
    fire(listeners, 'pointerup', { target: svg, clientX: 800 });

    assert.equal(createdButtons.length, 1, 'repeated init() calls must not multiply listener registrations into repeated commits');
  });
});
