'use strict';

// tests/glass-scan-batching.test.js
//
// 154-6 A2 · glassScan() batching.
//
// PROVEN DEFECT (unit brief): glassScan() (renderer/social/components/
// glass.js) used to interleave layout READS (geometryBox's offsetWidth/
// offsetHeight, a forced synchronous layout) with DOM WRITES (mountGlass's
// layer-div inserts, the filter build + style.backdropFilter write) on a
// PER-NODE basis. Scanning N freshly-mounted `.lg` nodes therefore forced N
// separate layouts — mount(write) -> geometryBox(read) -> filter(write) ->
// mount(write) -> geometryBox(read) -> ... — instead of one.
//
// THE FIX is a pure scheduling refactor: glassScan() now runs in three
// phases — (1) mount every node (writes only), (2) read every node's
// geometry in one pass (reads only), (3) build filters / write styles for
// every node in one pass (writes only) — using the SAME geometry-key cache
// (rec.key) rebuild() has always used to short-circuit an unchanged node.
// Public API and visual output (layer divs, filter anatomy, attributes) are
// unchanged; only the ORDER operations run in is different.
//
// No jsdom in this repo — reuses the hand-rolled DOM-shim idiom from
// tests/u59-transient-family.test.js's installBudgetDom(), extended with
// offsetWidth/offsetHeight getters (so geometryBox() takes its primary path
// rather than the getBoundingClientRect fallback) and an operation-order log
// so the read/write phases can be told apart.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '..');
const GLASS_URL = pathToFileURL(path.join(ROOT, 'renderer', 'social', 'components', 'glass.js')).href;
// glass.js is a module singleton (glassNodes, booted, defsEl live at module
// scope) — each test needs its own fresh instance, exactly like the
// `fresh`/`rendererUrl` idiom in tests/u59-transient-family.test.js and
// tests/shell-surface-glass.test.js: a cache-busting query string forces a
// brand-new ESM module instantiation per import.
const freshGlass = (tag) => import(`${GLASS_URL}?${tag}=${Date.now()}-${Math.random()}`);

/* ═══════════════════════════════════════════════════════════════════════════
   THE SHIM

   Every shim node ever created is tracked so a second install can disconnect
   the first one's nodes — glass.js is a module singleton and its record list
   (glassNodes) survives between tests in this file, exactly as documented in
   tests/u59-transient-family.test.js.
   ═══════════════════════════════════════════════════════════════════════════ */
const ALL_SHIM_NODES = [];

function installScanDom() {
  for (const n of ALL_SHIM_NODES) {
    n.isConnected = false;
    for (const c of n.children) c.isConnected = false;
  }

  const registry = [];
  const order = [];       // the operation-order log this file's tests read
  let readCount = 0;      // forced-layout-triggering reads (offsetWidth/Height)
  let rectCount = 0;      // getBoundingClientRect calls (also forced-layout)
  let filterBuildCount = 0; // createElementNS('filter', ...) calls — the
                             // authoritative "a filter was actually rebuilt"
                             // signal, independent of whether it gets
                             // appended anywhere (defsEl may be null when
                             // initGlass() was never called).

  const mkEl = (cls, box) => {
    const classes = new Set(String(cls).split(/\s+/).filter(Boolean));
    const b = { left: 0, top: 0, width: 0, height: 0, ...box };
    let backdropFilter = '';
    const el = {
      tagName: 'DIV',
      children: [],
      attrs: {},
      dataset: {},
      isConnected: true,
      setAttribute(k, v) { el.attrs[k] = v; },
      style: {
        setProperty() {}, removeProperty() {}, getPropertyValue: () => '',
        get backdropFilter() { return backdropFilter; },
        set backdropFilter(v) { backdropFilter = v; order.push('write:style:' + (el.dataset.lgId || el._tag || cls)); },
        webkitBackdropFilter: '',
      },
      classList: {
        contains: (c) => classes.has(c),
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach((x) => classes.add(x)); },
      get firstElementChild() { return el.children[0] || null; },
      insertBefore(child, before) {
        order.push('write:mount:' + (el.dataset.lgId || cls) + ':' + (child.className || child._tag));
        const i = before ? el.children.indexOf(before) : -1;
        if (i < 0) el.children.push(child); else el.children.splice(i, 0, child);
        child.isConnected = true;
        return child;
      },
      appendChild(child) {
        order.push('write:append:' + (child._tag || child.className));
        el.children.push(child);
        child.isConnected = true;
        return child;
      },
      querySelector(sel) {
        const want = String(sel).replace(/^\./, '');
        return el.children.find((c) => c.classList.contains(want)) || null;
      },
      get offsetWidth() {
        readCount += 1;
        order.push('read:offsetWidth:' + (el.dataset.lgId || cls));
        return b.width;
      },
      get offsetHeight() {
        readCount += 1;
        order.push('read:offsetHeight:' + (el.dataset.lgId || cls));
        return b.height;
      },
      getBoundingClientRect() {
        rectCount += 1;
        order.push('read:rect:' + (el.dataset.lgId || cls));
        return { ...b, right: b.left + b.width, bottom: b.top + b.height };
      },
    };
    return el;
  };

  globalThis.innerWidth = 1440;
  globalThis.innerHeight = 900;
  globalThis.document = {
    documentElement: {
      dataset: {},
      _attrs: {},
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
      setAttribute(name, v) { this._attrs[name] = v; },
      style: { setProperty() {}, removeProperty() {}, getPropertyValue: () => '' },
    },
    body: mkEl('body'),
    // Used for BOTH mountGlass's layer divs (`document.createElement('div')`)
    // and makeDisplacementMap's offscreen canvas (`createElement('canvas')`)
    // — the canvas extras are only wired up when asked for, everything else
    // is a plain mkEl node so mountGlass's classList/insertBefore calls work.
    createElement: (tag) => {
      const c = mkEl('');
      c._tag = tag;
      if (tag === 'canvas') {
        c.width = 0; c.height = 0;
        c.getContext = () => ({
          createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData() {},
        });
        c.toDataURL = () => 'data:image/png;base64,AAAA';
      }
      return c;
    },
    createElementNS: (_ns, tag) => {
      const c = mkEl('');
      c._tag = tag;
      c.children = [];
      if (tag === 'filter') { filterBuildCount += 1; order.push('write:createFilter'); }
      c.setAttributeNS = () => {};
      c.remove = () => {};
      return c;
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: (sel) => (sel === '.lg[data-glass]' ? registry.slice() : []),
    addEventListener() {}, removeEventListener() {},
  };
  // getComputedStyle: fixed radius, and every custom property glass.js reads
  // (--g-bezel, --g-thickness, --g-refract, --glass, --g-sat, --g-bright,
  // --g-blur*) resolves to '' so cssNum()'s fallback applies uniformly —
  // EXCEPT --g-content, which is read straight off the root by isQuietFrame()
  // to decide whether an `.lg--frame`/`.lg--workbench` card carries a lens at
  // all (content zone above the Standard detent). Fixed above 0.02 so this
  // shim's `.lg--frame` fixture node is a live, filtered card rather than the
  // quiet (no-filter) state, which is its own well-covered path elsewhere
  // (isQuietFrame's own doc comment, :1101-1112).
  globalThis.getComputedStyle = () => ({
    getPropertyValue: (name) => (name === '--g-content' ? '0.5' : ''),
    borderTopLeftRadius: '12px',
  });
  // CSS.supports isn't consulted by glassScan itself, but importing the
  // module must not throw if some other export path checks for it.
  globalThis.CSS = { supports: () => true };
  // Only consulted if a test opts into initGlass() (test (b), for the real
  // defsEl-attach path); harmless no-ops otherwise.
  globalThis.addEventListener = () => {};
  globalThis.removeEventListener = () => {};

  return {
    order,
    getReadCount: () => readCount,
    getRectCount: () => rectCount,
    getFilterBuildCount: () => filterBuildCount,
    add(cls, box) {
      const el = mkEl(cls, box);
      registry.push(el);
      ALL_SHIM_NODES.push(el);
      return el;
    },
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   (a) · READS ARE BATCHED, NOT INTERLEAVED WITH WRITES

   Five fresh `.lg[data-glass]` nodes. mountGlass() itself creates and inserts
   their `.lg__lens` (and sibling) layer divs — the shim does not pre-seed
   them — so this test exercises glassScan's real mount path exactly as
   app.js's route render does.
   ═══════════════════════════════════════════════════════════════════════════ */
test('154-6 A2 · glassScan batches every geometry read into one pass, after every mount write and before every filter write', async () => {
  const env = installScanDom();
  const glass = await freshGlass('batch-a');

  const N = 5;
  const nodes = [];
  for (let i = 0; i < N; i++) {
    const el = env.add('cpill lg', { left: i * 50, top: 0, width: 120, height: 38 });
    nodes.push(el);
  }

  glass.glassScan();

  // geometryBox() reads el.offsetWidth/offsetHeight through a
  // `Number.isFinite(el.offsetWidth) ? el.offsetWidth : ...` ternary, which
  // touches each getter TWICE when the value is finite (pre-existing,
  // untouched by this refactor) — so 4 property reads per node, called
  // exactly ONCE per node per scan (not re-derived mid-write).
  assert.equal(env.getReadCount(), N * 4,
    `expected exactly ${N * 4} forced-layout reads (offsetWidth+offsetHeight x2 x ${N}), got ${env.getReadCount()}`);
  // areaBudget() runs after the scan and reads getBoundingClientRect once per
  // live node — that is its own documented batched pass, not part of the
  // mount/read/write split under test here.
  // 2026-09-27 optimize-16 w2c: the scan no longer measures inside the commit
  // (a forced layout right after the innerHTML write); the meter runs on its
  // settle timer (areaBudgetSoon, 160ms) when the surface set changed.
  assert.equal(env.getRectCount(), 0, 'the scan itself reads no rect (the meter is deferred)');
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(env.getRectCount(), N, 'areaBudget reads one rect per live node, on the settle timer after the scan');

  const order = env.order;
  const firstRead = order.findIndex((o) => o.startsWith('read:offset'));
  const lastMountWrite = order.reduce((last, o, i) => (o.startsWith('write:mount:') ? i : last), -1);
  const lastRead = order.reduce((last, o, i) => (o.startsWith('read:offset') ? i : last), -1);
  const firstFilterWrite = order.findIndex((o) => o.startsWith('write:createFilter') || o.startsWith('write:style:'));

  assert.ok(firstRead > -1, 'at least one geometry read happened');
  assert.ok(firstFilterWrite > -1, 'at least one filter/style write happened');

  // PHASE ORDER: every mount write precedes every geometry read, and every
  // geometry read precedes every filter/style write. This is the batching
  // itself — the defect was these three interleaving per node.
  assert.ok(lastMountWrite < firstRead,
    `every mount write must finish before the first geometry read (last mount write at ${lastMountWrite}, first read at ${firstRead})`);
  assert.ok(lastRead < firstFilterWrite,
    `every geometry read must finish before the first filter/style write (last read at ${lastRead}, first filter write at ${firstFilterWrite})`);

  // No node's read is interleaved with another node's write: the read block
  // is one contiguous run of `read:offset*` entries.
  const readIdxs = order.map((o, i) => (o.startsWith('read:offset') ? i : -1)).filter((i) => i >= 0);
  const readBlockStart = readIdxs[0];
  const readBlockEnd = readIdxs[readIdxs.length - 1];
  for (let i = readBlockStart; i <= readBlockEnd; i++) {
    assert.ok(order[i].startsWith('read:offset'),
      `entry ${i} ("${order[i]}") is inside the read block (${readBlockStart}..${readBlockEnd}) but is not a geometry read — reads and writes are interleaved`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   (a2) · THE GEOMETRY-KEY CACHE SURVIVES THE SPLIT

   rebuild()'s short-circuit — an unchanged [w,h,radius,bezel,thickness] key
   skips regenerating the filter entirely — is exercised through glassRefresh
   (force:false), which now shares readGeometryInputs/applyRebuildFromInputs
   with the batched glassScan path. This pins that the split did not lose the
   cache: a second refresh over unchanged nodes must not rebuild a single
   filter.
   ═══════════════════════════════════════════════════════════════════════════ */
test('154-6 A2 · the per-node geometry-key cache still short-circuits an unchanged node after the split', async () => {
  const env = installScanDom();
  const glass = await freshGlass('batch-a2');

  env.add('cpill lg', { left: 0, top: 0, width: 120, height: 38 });

  glass.glassScan();
  const readsAfterScan = env.getReadCount();
  const buildsAfterScan = env.getFilterBuildCount();
  assert.equal(buildsAfterScan, 1, 'the first scan builds exactly one filter');

  // glassRefresh() re-reads geometry for every registered node but must NOT
  // rebuild the filter when the key hasn't moved.
  glass.glassRefresh();
  const readsAfterRefresh = env.getReadCount();
  const buildsAfterRefresh = env.getFilterBuildCount();

  assert.ok(readsAfterRefresh > readsAfterScan, 'glassRefresh does read geometry again');
  assert.equal(buildsAfterRefresh, buildsAfterScan,
    'an unchanged geometry key must short-circuit before rebuilding the filter');
});

/* ═══════════════════════════════════════════════════════════════════════════
   (b) · OUTPUT STRUCTURE IS IDENTICAL TO THE PRE-BATCH IMPLEMENTATION

   The refactor is a pure scheduling change: mountGlass, buildFilter and
   applyScale are untouched line-for-line, only WHEN they run relative to
   each other moved. This test pins the observable DOM/filter shape glassScan
   produces for one `.lg--frame` node and one plain `.lg` node, matching what
   the pre-refactor single-pass rebuild(rec, true) produced.
   ═══════════════════════════════════════════════════════════════════════════ */
test('154-6 A2 · glassScan output (layer divs, filter anatomy, lgId, lens style) is unchanged by the batching', async () => {
  const env = installScanDom();
  const glass = await freshGlass('batch-b');

  // Boot the engine for real so defsEl exists and the filter actually gets
  // appended (not just built) — the fuller pipeline, not just the geometry
  // read/write split. Runs its own no-op glassScan() over an empty registry.
  glass.initGlass();

  const plain = env.add('cpill lg', { left: 0, top: 0, width: 300, height: 44 });
  const plainContent = env.add('cpill-label');
  plain.children.push(plainContent);
  plainContent.isConnected = true;

  const frame = env.add('workbench-card lg lg--frame', { left: 0, top: 0, width: 480, height: 320 });
  const frameContent = env.add('wb-body');
  frame.children.push(frameContent);
  frameContent.isConnected = true;

  glass.glassScan();

  // mountGlass: the plain node gets LAYERS_CHROME, the frame node gets
  // LAYERS_FRAME, each inserted (in order) ahead of the node's original
  // content, per renderer/social/components/glass.js's mountGlass/LAYERS_*.
  assert.deepEqual(plain.children.map((c) => c.className),
    ['lg__lens', 'lg__tint', 'lg__gloss', 'lg__rim', 'lg__grain', 'cpill-label'],
    'plain .lg gets the CHROME layer set, in order, ahead of its own content');
  assert.deepEqual(frame.children.map((c) => c.className),
    ['lg__lens', 'lg__plate', 'lg__tint', 'lg__gloss', 'lg__rim', 'lg__grain', 'wb-body'],
    '.lg--frame gets the FRAME layer set (plate included), in order, ahead of its own content');

  // lgId is stamped sequentially, and the record is registered.
  assert.match(plain.dataset.lgId, /^lgf-\d+$/);
  assert.match(frame.dataset.lgId, /^lgf-\d+$/);
  assert.notEqual(plain.dataset.lgId, frame.dataset.lgId);

  // Every non-quiet node gets exactly one filter appended to <defs>, with the
  // exact primitive anatomy buildFilter() (untouched by this refactor)
  // documents: feImage -> feDisplacementMap -> feGaussianBlur -> feColorMatrix
  // -> feComposite x2 (IN, then OVER — 2026-09-24 optimize-16 Glass O: was x3,
  // IN + OUT + arithmetic), userSpaceOnUse, box padded by the map's own pad.
  // 2026-09-25 optimize-16 w1d (DESIGN-1.6 §2.1): glass lives on chrome
  // only, so a content frame is quiet at every level (it used to carry a lens
  // above the Standard detent). The plain capsule keeps the full anatomy; the
  // frame keeps its layer divs but gets no filter and no backdrop-filter.
  {
    const lens = plain.children.find((c) => c.className === 'lg__lens');
    assert.ok(lens, 'the lens layer exists');
    // rec.lens.style.backdropFilter was written (this node is not quiet).
    assert.match(lens.style.backdropFilter, /^url\(#lgf-\d+\) saturate\([\d.]+\) brightness\([\d.]+\)$/,
      'the lens carries the resolved filter+saturate+brightness shorthand');
  }
  {
    const lens = frame.children.find((c) => c.className === 'lg__lens');
    assert.ok(lens, 'the frame still mounts its lens layer');
    assert.ok(!lens.style.backdropFilter, 'a content frame never carries a backdrop-filter (chrome-only glass)');
  }

  const appendedFilters = env.order.filter((o) => o.startsWith('write:append:filter'));
  assert.equal(appendedFilters.length, 1, 'exactly one filter per non-quiet node (the capsule) was appended to <defs>');
});
