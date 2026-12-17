'use strict';

// tests/xtabs-keys.test.js — F-2: the shared `.xtabs` tablist keyboard
// engine (components/xtabs-keys.js), lifted out of the Music-only A192 fix
// (screens/music/xtabs-keys.js) so Content's identical `.xtabs` tablist
// (screens/content/filters.js:renderViewTabs) gets the same working
// roving-tabindex + arrow-key behaviour instead of repeating the defect.
//
// Mirrors tests/roving-tabindex.test.js's own shim posture (no jsdom in this
// repo): a minimal hand-rolled FakeElement + a document stub the test drives
// directly by firing keydown. That file pins core/roving-tabindex.js's
// no-wrap chart-point pattern; this one pins the DIFFERENT contract xtabs
// deliberately uses — WAI-ARIA's "Tabs with Manual Activation" WRAPS at
// both ends (screens/music/xtabs-keys.js's original header explains why the
// two mitigations differ) — plus the generalization itself: ONE listener
// answers BOTH a `#music-xtabs` and a `#content-xtabs` tablist without a
// second implementation, and the Music re-export is the same function
// object as the shared module's export (no duplicate engine).
//
// Covers:
//   1. initXtabsKeys(): ArrowRight/ArrowLeft move + WRAP at both ends.
//   2. Home/End jump to the first/last tab.
//   3. Modifier keys (meta/ctrl/alt) and unrelated keys are ignored.
//   4. Scoping: only fires inside an element that is BOTH `.xtabs` AND
//      `role="tablist"` — a look-alike missing either is a no-op.
//   5. A single-tab list is a no-op (nothing to move to).
//   6. Idempotent — N calls register exactly one keydown listener.
//   7. Cross-screen generalization: the SAME engine instance drives a
//      `#music-xtabs` tablist and a `#content-xtabs` tablist without
//      re-registration or cross-talk (each list is scoped to its own DOM
//      subtree via closest()).
//   8. screens/music/xtabs-keys.js re-exports (not re-implements)
//      components/xtabs-keys.js's initXtabsKeys — same function reference.
//   9. screens/content/filters.js's renderViewTabs: roving tabindex (only
//      the selected tab is tabindex="0", the rest are "-1") and
//      aria-controls, matching the markup contract the engine assumes.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadShared() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'xtabs-keys.js')
    + '?bust=' + Math.random()
  );
}

async function loadMusicReExport() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'xtabs-keys.js')
    + '?bust=' + Math.random()
  );
}

// No cache-busting here, deliberately: the identity test below needs the
// SAME module cache entry the music re-export's own (bust-free) relative
// import resolves to, or the comparison would fail on cache-key mismatch
// rather than on an actual duplicate implementation.
async function loadSharedUnbusted() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'xtabs-keys.js')
  );
}

async function loadFilters() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'filters.js')
  );
}

// ---------------------------------------------------------------------------
// Minimal DOM shim — just enough Element/Document surface for this module:
// closest('.xtabs[role="tablist"]'), querySelectorAll('[role="tab"]'),
// getAttribute/setAttribute, a document-level keydown listener the test
// drives directly. Mirrors tests/roving-tabindex.test.js's FakeElement.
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

  _classList() {
    return String(this._attrs.get('class') || '').split(/\s+/).filter(Boolean);
  }

  // Only the exact selector shape this module uses: a list of
  // `.<class>[role="tablist"]` (1.9 Task 8a added `.kit-seg[role="tablist"]`).
  closest(selector) {
    const classes = selector.split(',').map((s) => {
      const m = /^\s*\.([\w-]+)\[role="tablist"\]\s*$/.exec(s);
      if (!m) throw new Error(`unsupported selector in shim: ${selector}`);
      return m[1];
    });
    let node = this;
    while (node) {
      if (classes.some((c) => node._classList().includes(c)) && node.getAttribute('role') === 'tablist') return node;
      node = node.parentNode || null;
    }
    return null;
  }

  querySelectorAll(selector) {
    if (selector !== '[role="tab"]') throw new Error(`unsupported selector in shim: ${selector}`);
    const out = [];
    const walk = (el) => {
      for (const child of el.children) {
        if (child.getAttribute('role') === 'tab') out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  focus() {
    this._focused = true;
  }

  click() {
    this._clicked = true;
  }
}

// Default shape matches Content's own markup — a non-native `<span
// role="tab">` (screens/content/filters.js's renderViewTabs(), which mirrors
// the artifact's own element choice, L1). Music's tabs are real `<button>`s
// (screens/music/view.js's `_subnav()`) — pass tag: 'BUTTON' for those cases.
function makeTab(attrs = {}) {
  const { tag = 'span', ...rest } = attrs;
  return new FakeElement(tag.toUpperCase(), { role: 'tab', tabindex: '-1', ...rest });
}

function makeTablist(id, tabs) {
  const list = new FakeElement('div', { class: 'xtabs', role: 'tablist', id });
  for (const t of tabs) list.appendChild(t);
  return list;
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
  const base = { metaKey: false, ctrlKey: false, altKey: false, preventDefault: () => {} };
  for (const fn of (listeners[type] || [])) fn({ ...base, ...ev });
}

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

// ---------------------------------------------------------------------------
// 1-2. ArrowRight/ArrowLeft/Home/End — move + WRAP.
// ---------------------------------------------------------------------------

test('initXtabsKeys: ArrowRight moves focus + roving tabindex to the next tab', async () => {
  const tabs = [makeTab(), makeTab(), makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('music-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => { prevented = true; } });
    assert.ok(prevented);
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '-1');
    assert.strictEqual(tabs[1].getAttribute('tabindex'), '0');
    assert.strictEqual(tabs[2].getAttribute('tabindex'), '-1');
    assert.ok(tabs[1]._focused);
  });
});

test('initXtabsKeys: ArrowRight WRAPS from the last tab back to the first (APG manual-activation tabs, unlike the no-wrap chart roving-tabindex)', async () => {
  const tabs = [makeTab(), makeTab(), makeTab()];
  tabs[2].setAttribute('tabindex', '0');
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[2] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '0');
    assert.strictEqual(tabs[2].getAttribute('tabindex'), '-1');
    assert.ok(tabs[0]._focused);
  });
});

test('initXtabsKeys: ArrowLeft WRAPS from the first tab to the last', async () => {
  const tabs = [makeTab(), makeTab(), makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('music-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowLeft' });
    assert.strictEqual(tabs[2].getAttribute('tabindex'), '0');
    assert.ok(tabs[2]._focused);
  });
});

test('initXtabsKeys: Home jumps to the first tab, End jumps to the last', async () => {
  const tabs = [makeTab(), makeTab(), makeTab()];
  tabs[1].setAttribute('tabindex', '0');
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[1] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'End' });
    assert.strictEqual(tabs[2].getAttribute('tabindex'), '0');
    active.current = tabs[2];
    fire(listeners, 'keydown', { key: 'Home' });
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '0');
  });
});

// ---------------------------------------------------------------------------
// Activation (Enter/Space) — the two-path fix the live rig proving THIS
// unit caught: Music's <button> tabs get free native activation and must
// NOT be double-clicked by this engine; Content's <span role="tab"> tabs get
// NO native activation and must be, or arrow-key focus movement lands on a
// dead end (findable, but never selectable, by keyboard).
// ---------------------------------------------------------------------------

test('initXtabsKeys: Enter activates a non-native (span) tab via el.click() — Content\'s own element shape', async () => {
  const tabs = [makeTab(), makeTab()]; // default tag: span
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[1] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'Enter', preventDefault: () => { prevented = true; } });
    assert.ok(prevented);
    assert.ok(tabs[1]._clicked, 'click() was synthesized on the focused span tab');
    assert.ok(!tabs[0]._clicked, 'the OTHER tab is untouched');
  });
});

test('initXtabsKeys: Space (" ") also activates a non-native tab', async () => {
  const tabs = [makeTab(), makeTab()];
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: ' ' });
    assert.ok(tabs[0]._clicked);
  });
});

test('initXtabsKeys: Enter on a NATIVE <button> tab does nothing (Music) — the browser already fired the click; re-clicking here would double-activate', async () => {
  const tabs = [makeTab({ tag: 'button' }), makeTab({ tag: 'button' })];
  makeTablist('music-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'Enter', preventDefault: () => { prevented = true; } });
    assert.ok(!tabs[0]._clicked, 'engine never calls .click() on a native button tab');
    assert.ok(!prevented, 'native default action is left alone');
  });
});

test('initXtabsKeys: Enter on a focused element that is not role="tab" is ignored', async () => {
  const plain = new FakeElement('SPAN', { role: 'button' });
  const active = { current: plain };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    assert.doesNotThrow(() => fire(listeners, 'keydown', { key: 'Enter' }));
    assert.ok(!plain._clicked);
  });
});

test('initXtabsKeys: Enter on a span role="tab" OUTSIDE any .xtabs[role="tablist"] is a no-op', async () => {
  const tab = makeTab();
  const active = { current: tab };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'Enter' });
    assert.ok(!tab._clicked, 'no enclosing tablist — not this component\'s concern');
  });
});

test('initXtabsKeys: a modifier held with Enter (e.g. Cmd+Enter) is ignored — same modifier guard as the arrow-key path', async () => {
  const tabs = [makeTab(), makeTab()];
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'Enter', metaKey: true });
    assert.ok(!tabs[0]._clicked);
  });
});

// ---------------------------------------------------------------------------
// 3. Modifiers + unrelated keys ignored.
// ---------------------------------------------------------------------------

test('initXtabsKeys: a modifier held (meta/ctrl/alt) is ignored — browser/OS shortcuts pass through', async () => {
  const tabs = [makeTab(), makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('music-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight', metaKey: true });
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '0', 'unmoved');
  });
});

test('initXtabsKeys: a key other than ArrowLeft/ArrowRight/Home/End is ignored', async () => {
  const tabs = [makeTab(), makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'ArrowDown', preventDefault: () => { prevented = true; } });
    assert.ok(!prevented);
  });
});

// ---------------------------------------------------------------------------
// 4. Scoping — must be BOTH .xtabs AND role=tablist.
// ---------------------------------------------------------------------------

test('initXtabsKeys: focus outside any .xtabs[role="tablist"] is a no-op (never throws)', async () => {
  const plain = new FakeElement('div', {});
  const active = { current: plain };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    assert.doesNotThrow(() => fire(listeners, 'keydown', { key: 'ArrowRight' }));
  });
});

test('initXtabsKeys: a role="tab" element whose ancestor lacks the .xtabs class is a no-op (component contract, not just role)', async () => {
  const tabs = [makeTab(), makeTab()];
  const list = new FakeElement('div', { role: 'tablist' }); // no .xtabs class
  for (const t of tabs) list.appendChild(t);
  tabs[0].setAttribute('tabindex', '0');
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '0', 'never moved — not a real .xtabs tablist');
  });
});

// ---------------------------------------------------------------------------
// 5. Single-tab list — nothing to move to.
// ---------------------------------------------------------------------------

test('initXtabsKeys: a tablist with fewer than 2 tabs is a no-op', async () => {
  const tabs = [makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('music-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    let prevented = false;
    fire(listeners, 'keydown', { key: 'ArrowRight', preventDefault: () => { prevented = true; } });
    assert.ok(!prevented);
  });
});

// ---------------------------------------------------------------------------
// 6. Idempotent registration.
// ---------------------------------------------------------------------------

test('initXtabsKeys: idempotent — N calls register exactly one keydown listener', async () => {
  const tabs = [makeTab(), makeTab()];
  tabs[0].setAttribute('tabindex', '0');
  makeTablist('content-xtabs', tabs);
  const active = { current: tabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    initXtabsKeys();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(tabs[1].getAttribute('tabindex'), '0');
    assert.strictEqual((listeners.keydown || []).length, 1);
  });
});

// ---------------------------------------------------------------------------
// 7. Cross-screen generalization: ONE engine, TWO independent tablists.
// ---------------------------------------------------------------------------

test('initXtabsKeys: one engine instance drives a #music-xtabs list and a #content-xtabs list independently (F-2 lift, no per-screen re-registration)', async () => {
  const musicTabs = [makeTab(), makeTab()];
  musicTabs[0].setAttribute('tabindex', '0');
  makeTablist('music-xtabs', musicTabs);

  const contentTabs = [makeTab(), makeTab(), makeTab()];
  contentTabs[0].setAttribute('tabindex', '0');
  makeTablist('content-xtabs', contentTabs);

  const active = { current: musicTabs[0] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys } = await loadShared();
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(musicTabs[1].getAttribute('tabindex'), '0', 'music list moved');
    assert.strictEqual(contentTabs[0].getAttribute('tabindex'), '0', 'content list untouched by a keypress focused on music');

    active.current = contentTabs[0];
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(contentTabs[1].getAttribute('tabindex'), '0', 'content list moved on its own subsequent keypress');
    assert.strictEqual(musicTabs[1].getAttribute('tabindex'), '0', 'music list state undisturbed');
  });
});

// ---------------------------------------------------------------------------
// 8. Music's own module is a re-export, not a second implementation.
// ---------------------------------------------------------------------------

test('screens/music/xtabs-keys.js: initMusicXtabsKeys is the SAME function object as the shared module export (re-export, not a duplicate engine)', async () => {
  const shared = await loadSharedUnbusted();
  const musicMod = await loadMusicReExport();
  assert.strictEqual(musicMod.initMusicXtabsKeys, shared.initXtabsKeys);
});

// ---------------------------------------------------------------------------
// 9. Content's view switch (1.9 Plan D Content Task 1): Content is no longer
//    an `.xtabs` user. Its Posts | Table | Calendar switch is the kit K2
//    segmented in the page head (view.js renderContentHead), a
//    `.kit-seg[role="tablist"]` this same engine drives (section 10): roving
//    tabindex, aria-selected on the current view.
// ---------------------------------------------------------------------------

async function loadContentView() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'content', 'view.js')
  );
}

test('content view switch: only the selected tab is tabindex="0", the rest are "-1" (roving tabindex, not every tab in the Tab order)', async () => {
  const { renderContentHead } = await loadContentView();
  const html = renderContentHead({ contentFilters: { view: 'table' } });
  assert.match(html, /data-value="posts"[^>]*>/);
  assert.match(html, /tabindex="-1"[^>]*data-action="content-view" data-value="posts"/);
  assert.match(html, /tabindex="0"[^>]*data-action="content-view" data-value="table"/);
  assert.match(html, /tabindex="-1"[^>]*data-action="content-view" data-value="calendar"/);
});

test('content view switch: a kit tablist (not .xtabs), every tab role="tab" with aria-selected matching fs.view', async () => {
  const { renderContentHead } = await loadContentView();
  const html = renderContentHead({ contentFilters: { view: 'calendar' } });
  assert.match(html, /<div class="kit-seg kit-seg--md" role="tablist" aria-label="Content view"/);
  assert.doesNotMatch(html, /class="xtabs"|id="content-xtabs"/);
  assert.match(html, /aria-selected="true"[^>]*data-value="calendar"/);
  assert.match(html, /aria-selected="false"[^>]*data-value="posts"/);
  const { renderContentFilterBar, initContentFilters } = await loadFilters();
  assert.doesNotMatch(renderContentFilterBar(initContentFilters(), {}, {}), /class="xtabs"|aria-label="Content view"/,
    'the toolbar no longer carries a view tablist (its one kit tablist is the Order segmented, Task 4)');
});

// ---------------------------------------------------------------------------
// 10. 1.9 Task 8a (ruling R45): the K2 kit segmented control is a
//     `.kit-seg[role="tablist"]` of real <button role="tab">; the same engine
//     moves focus and wraps inside it, and leaves Enter/Space to the button.
// ---------------------------------------------------------------------------

test('initXtabsKeys: arrows, Home and End also move and wrap inside a .kit-seg tablist', async () => {
  const tabs = [makeTab({ tag: 'BUTTON' }), makeTab({ tag: 'BUTTON' }), makeTab({ tag: 'BUTTON' })];
  tabs[2].setAttribute('tabindex', '0');
  const list = new FakeElement('div', { class: 'kit-seg kit-seg--md', role: 'tablist' });
  for (const t of tabs) list.appendChild(t);
  const active = { current: tabs[2] };
  await withDocument(active, async ({ listeners }) => {
    const { initXtabsKeys, TABLIST_SELECTOR } = await loadShared();
    assert.match(TABLIST_SELECTOR, /\.kit-seg\[role="tablist"\]/);
    initXtabsKeys();
    fire(listeners, 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(tabs[0].getAttribute('tabindex'), '0', 'wraps to the first');
    assert.ok(tabs[0]._focused);
    active.current = tabs[0];
    fire(listeners, 'keydown', { key: 'End' });
    assert.strictEqual(tabs[2].getAttribute('tabindex'), '0');
    active.current = tabs[2];
    fire(listeners, 'keydown', { key: 'Enter' });
    assert.ok(!tabs[2]._clicked, 'a real button activates itself; the engine does not click it again');
  });
});
