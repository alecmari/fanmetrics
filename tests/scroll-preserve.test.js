// Unit tests for the renderer's scroll-preservation helpers — Bug 6.4.
//
// The helpers live inside renderer/social/app.js (a vanilla-JS ESM that loads
// in the Electron renderer process). To unit-test them in node:test we
// extract the three helper bodies from the source via the same private-export
// pattern that other tests in this suite use, and run them under a minimal
// document/window stub.

'use strict';

const { test, before } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'renderer', 'social', 'app.js'),
  'utf8'
);

function extractDecl(src, declStart) {
  let depth = 0;
  let i = src.indexOf('{', declStart);
  for (; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(declStart, i + 1);
    }
  }
  throw new Error('unbalanced braces');
}

function loadHelpers() {
  // D-43: _focusWithoutContentScroll was removed from app.js (dead code with no
  // production callers). The remaining helpers are the scroll-preservation core.
  const decls = [
    '_snapshotScroll',
    '_applyScrollRestore',
    'preserveScrollAround',
    '_contentScrollTop',
    '_restoreContentScrollTo',
  ]
    .map((name) => {
      const idx = SRC.indexOf(`function ${name}`);
      assert.ok(idx >= 0, `missing decl for ${name}`);
      return extractDecl(SRC, idx);
    })
    .join('\n');
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'window',
    'document',
    'requestAnimationFrame',
    `${decls}; return { _snapshotScroll, _applyScrollRestore, preserveScrollAround, _contentScrollTop, _restoreContentScrollTo };`
  );
  return factory;
}

function makeFakeDom({
  scrollY = 0,
  scrollHeight = 5000,
  innerHeight = 1000,
  containers = {},
  contentScrollTop = 0,
  contentScrollHeight = 5000,
  contentClientHeight = 1000,
} = {}) {
  const state = { windowY: scrollY };
  const containerEls = Object.entries(containers).map(([id, value]) => {
    const offsets = typeof value === 'number' ? { top: value, left: 0 } : value;
    return {
      dataset: { scrollPreserve: id },
      scrollTop: offsets.top || 0,
      scrollLeft: offsets.left || 0,
    };
  });
  const contentEl = {
    scrollTop: contentScrollTop,
    scrollHeight: contentScrollHeight,
    clientHeight: contentClientHeight,
  };
  const fakeWindow = {
    get scrollY() { return state.windowY; },
    set scrollY(v) { state.windowY = v; },
    pageYOffset: null,
    innerHeight,
    scrollTo: (x, y) => { state.windowY = y; },
  };
  const fakeDoc = {
    documentElement: { scrollHeight },
    querySelector: (sel) => (sel === '.content' ? contentEl : null),
    querySelectorAll: (sel) => {
      assert.equal(sel, '[data-scroll-preserve]', 'unexpected selector');
      return containerEls;
    },
  };
  // Fake rAF: execute synchronously so tests can assert immediately.
  const rAF = (fn) => { fn(); return 0; };
  return { fakeWindow, fakeDoc, rAF, state, containerEls, contentEl };
}

let factory;
before(() => { factory = loadHelpers(); });

test('snapshot captures content scroll, window scroll, and all marked containers', () => {
  const dom = makeFakeDom({
    scrollY: 800,
    contentScrollTop: 640,
    containers: { 'dash-tab': 200, 'sidebar': 50 },
  });
  const { _snapshotScroll } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  const snap = _snapshotScroll();
  assert.equal(snap.windowY, 800);
  assert.equal(snap.contentY, 640);
  assert.deepEqual(snap.containers, {
    'dash-tab': { top: 200, left: 0 },
    sidebar: { top: 50, left: 0 },
  });
});

test('snapshot survives missing pageYOffset (fallback path)', () => {
  const dom = makeFakeDom({ scrollY: 0 });
  // Force scrollY to undefined to exercise the pageYOffset fallback.
  Object.defineProperty(dom.fakeWindow, 'scrollY', { value: undefined, writable: true });
  Object.defineProperty(dom.fakeWindow, 'pageYOffset', { value: 420, writable: true });
  const { _snapshotScroll } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  const snap = _snapshotScroll();
  assert.equal(snap.windowY, 420);
});

test('restore applies window scroll clamped to new maxY', () => {
  // New layout is only 1500 px tall total, viewport 1000 → maxY=500. Snap
  // was at 800 (taken when page was tall), so restore must clamp to 500.
  const dom = makeFakeDom({ scrollHeight: 1500, innerHeight: 1000 });
  const { _applyScrollRestore } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  _applyScrollRestore({ windowY: 800, containers: {} });
  assert.equal(dom.state.windowY, 500);
});

test('restore applies content scroll clamped to new content height', () => {
  const dom = makeFakeDom({ contentScrollHeight: 1400, contentClientHeight: 900 });
  const { _applyScrollRestore } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  _applyScrollRestore({ windowY: 0, contentY: 950, containers: {} });
  assert.equal(dom.contentEl.scrollTop, 500);
});

test('restore applies container scroll offsets by data-scroll-preserve id', () => {
  const dom = makeFakeDom({ containers: { 'dash-tab': 0, 'sidebar': 0 } });
  const { _applyScrollRestore } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  _applyScrollRestore({
    windowY: 0,
    containers: {
      'dash-tab': { top: 250, left: 80 },
      sidebar: { top: 75, left: 10 },
    },
  });
  const tab = dom.containerEls.find((el) => el.dataset.scrollPreserve === 'dash-tab');
  const sidebar = dom.containerEls.find((el) => el.dataset.scrollPreserve === 'sidebar');
  assert.equal(tab.scrollTop, 250);
  assert.equal(tab.scrollLeft, 80);
  assert.equal(sidebar.scrollTop, 75);
  assert.equal(sidebar.scrollLeft, 10);
});

test('restore still accepts legacy numeric container snapshots', () => {
  const dom = makeFakeDom({ containers: { 'dash-tab': { top: 0, left: 40 } } });
  const { _applyScrollRestore } = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  _applyScrollRestore({ windowY: 0, containers: { 'dash-tab': 250 } });
  const tab = dom.containerEls.find((el) => el.dataset.scrollPreserve === 'dash-tab');
  assert.equal(tab.scrollTop, 250);
  assert.equal(tab.scrollLeft, 40);
});

test('preserveScrollAround restores after synchronous work', () => {
  const dom = makeFakeDom({ scrollY: 800 });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  helpers.preserveScrollAround(() => { dom.state.windowY = 0; }); // simulate render wiping scroll
  assert.equal(dom.state.windowY, 800);
});

test('preserveScrollAround restores content scroll after reload render removes .content', () => {
  const dom = makeFakeDom({ contentScrollTop: 720, contentScrollHeight: 3000, contentClientHeight: 900 });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  helpers.preserveScrollAround(() => {
    // Simulate rerenderWithLoad(): the loading render removes the shell
    // content scroller, then the final render mounts a fresh one at top.
    dom.contentEl.scrollTop = 0;
  });
  assert.equal(dom.contentEl.scrollTop, 720);
});

test('preserveScrollAround restores horizontal tab-strip scroll', () => {
  const dom = makeFakeDom({ containers: { 'recent-tabs': { top: 0, left: 360 } } });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  helpers.preserveScrollAround(() => {
    const tabs = dom.containerEls.find((el) => el.dataset.scrollPreserve === 'recent-tabs');
    tabs.scrollLeft = 0;
  });
  const tabs = dom.containerEls.find((el) => el.dataset.scrollPreserve === 'recent-tabs');
  assert.equal(tabs.scrollLeft, 360);
});

test('preserveScrollAround restores after async work via .finally', async () => {
  const dom = makeFakeDom({ scrollY: 800 });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  await helpers.preserveScrollAround(async () => {
    dom.state.windowY = 0;
    await Promise.resolve();
  });
  assert.equal(dom.state.windowY, 800);
});

test('preserveScrollAround restores even when sync work throws', () => {
  const dom = makeFakeDom({ scrollY: 800 });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  assert.throws(() => {
    helpers.preserveScrollAround(() => {
      dom.state.windowY = 0;
      throw new Error('boom');
    });
  }, /boom/);
  assert.equal(dom.state.windowY, 800);
});

test('preserveScrollAround restores after rejected async work', async () => {
  const dom = makeFakeDom({ scrollY: 800 });
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  await assert.rejects(
    helpers.preserveScrollAround(async () => {
      dom.state.windowY = 0;
      throw new Error('boom-async');
    }),
    /boom-async/
  );
  assert.equal(dom.state.windowY, 800);
});

test('preserveScrollAround returns the result of the sync work', () => {
  const dom = makeFakeDom();
  const helpers = factory(dom.fakeWindow, dom.fakeDoc, dom.rAF);
  const out = helpers.preserveScrollAround(() => 42);
  assert.equal(out, 42);
});

// D-43: _focusWithoutContentScroll test cases removed — the function was removed
// from app.js as dead code per audit finding D-43 (no production callers).
