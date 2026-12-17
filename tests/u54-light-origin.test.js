'use strict';

// 2026-09-24 optimize-16 (C3): --g-energy had no CSS consumer, so light-origin.js
// no longer writes it; assertions that a lit surface carried '1.000' now assert
// it carries nothing (the spec-x/y assertions still prove the surface is lit).

// U5.4 — the interactive light origin.
//
// audit §8 improvement 4: "update --g-spec-x, --g-spec-y, and energy through
// one requestAnimationFrame-coalesced delegated pointer/focus writer. Do not
// regenerate filters/maps on movement. Settle in under ~240ms; disable travel
// for Reduced Motion/Transparency."
//
// The two audit gates these tests exist to hold shut:
//   · "Pointer/focus response appears within one frame and settles under
//      roughly 240ms."
//   · "Pointer motion regenerates no filters, causes no layout thrash, and
//      writes at most once per animation frame."
//
// Every test imports the module through a CACHE-BUSTED specifier so it gets a
// virgin copy of the module-level state (installed flag, coalescing flag,
// settle clock). Sharing one instance across scenarios would make the
// disablement tests depend on whatever the previous test left behind.
//
// ─── B-6 ROUND 2 · THE WRITE TARGET MOVED, AND SO DID THESE PINS ────────────
// U5.4 originally wrote --g-spec-x / --g-spec-y / --g-energy on <html>, and
// this file pinned that. Round 1 typed the three with @property; the re-trace
// showed the registration was INERT as an invalidation bound (still 1871
// elements per recalc) because `inherits: true` dirties every descendant of
// :root on write. The fix moved the write target to the `.lg[data-glass]`
// SURFACE under the pointer, where an element-level custom property beats the
// :root value for exactly the subtree that consumes it.
//
// The pins this change retires, quoted so the swap is legible rather than
// silent — every one of them asserted a value ON THE ROOT:
//
//   test 1  : "only the three origin/energy properties may be written"
//             (unchanged in spirit; the transcript is now the SURFACE's)
//   test 5  : assert.equal(dom.val('--g-spec-x'), '30.0%',
//                          'and the root landed exactly on the idle origin');
//             assert.equal(dom.val('--g-spec-y'), '14.0%');
//   test 9  : assert.equal(dom.val('--g-energy'), '0.000',
//                          'and that landed on the root');
//   test 10 : assert.equal(dom.val('--g-spec-x'), '30.0%', 'parked on the idle origin');
//             assert.equal(dom.val('--g-spec-y'), '14.0%');
//             assert.equal(dom.val('--g-energy'), '0.000');
//
// What replaces them is STRICTLY STRONGER, not weaker: rest is now the ABSENCE
// of an inline override (three removeProperty calls) with the root left
// untouched at the stylesheet's own '30%' / '14%' / '0', so each of the above
// becomes a pair of assertions — the surface is released AND the root was
// never written. The disablement gates (tests 6-8) are unchanged and still
// demand zero writes of any kind anywhere.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const MODULE_PATH = path.join(ROOT, 'renderer', 'social', 'components', 'light-origin.js');
const SRC = fs.readFileSync(MODULE_PATH, 'utf8');

let bust = 0;
function freshImport() {
  bust += 1;
  return import(`${pathToFileURL(MODULE_PATH).href}?u54=${bust}`);
}

/* ═══════════════════════════════════════════════════════════════════════════
   THE HARNESS — a minimal DOM, a driven rAF, a stubbed matchMedia
   ═══════════════════════════════════════════════════════════════════════════ */

function makeListenerHost(name) {
  const listeners = new Map();
  return {
    __name: name,
    __listeners: listeners,
    __addCalls: 0,
    addEventListener(type, fn) {
      this.__addCalls += 1;
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const a = listeners.get(type) || [];
      listeners.set(type, a.filter((x) => x !== fn));
    },
  };
}

function installDom(opts) {
  const o = opts || {};

  // ── the instrumented root ────────────────────────────────────────────────
  // `writes` is the transcript every coalescing assertion reads: one entry per
  // setProperty call, tagged with the frame it happened in.
  const writes = [];
  let frameNo = 0;

  // One instrumented style bag. `where` tags every entry in the transcript so
  // a root write is impossible to mistake for a surface write, and
  // removeProperty is recorded too — because after B-6 the rest state IS a
  // removeProperty, and a test that only watched setProperty could not tell
  // "released to the cascade" from "never touched".
  function instrumentedStyle(where, seed) {
    return {
      _v: { ...(seed || {}) },
      setProperty(k, v) {
        this._v[k] = v;
        writes.push({ where, op: 'set', prop: k, value: v, frame: frameNo });
      },
      removeProperty(k) {
        delete this._v[k];
        writes.push({ where, op: 'remove', prop: k, value: '', frame: frameNo });
      },
      getPropertyValue(k) { return this._v[k] || ''; },
    };
  }

  const docEl = Object.assign(makeListenerHost('html'), {
    dataset: o.dataGlass ? { glass: o.dataGlass } : {},
    // The stylesheet's own rest values are the starting point, exactly as
    // 00-base.css:492-493 and :557 declare them and 01-properties.css types
    // them. After B-6 NOTHING in this module may touch them, ever — not on a
    // move, not on a settle, not on a disablement flip.
    style: instrumentedStyle('root', { '--g-spec-x': '30%', '--g-spec-y': '14%', '--g-energy': '0' }),
  });

  // ── the glass surfaces the light may write on ────────────────────────────
  let surfaceSeq = 0;
  function makeSurface(name) {
    surfaceSeq += 1;
    const id = name || `lg${surfaceSeq}`;
    const surface = {
      __name: id,
      style: instrumentedStyle(id, {}),
      getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 100 }; },
    };
    surface.closest = (sel) => (sel === '.lg[data-glass]' || sel === '.lg' ? surface : null);
    // A node inside the surface — what a real pointermove/focusin target is.
    surface.__child = { closest: surface.closest };
    return surface;
  }
  const surface = makeSurface('lgA');
  // A node that is inside no glass at all.
  const offGlass = { closest: () => null };

  const body = Object.assign(makeListenerHost('body'), { innerHTML: '' });

  const doc = Object.assign(makeListenerHost('document'), {
    documentElement: docEl,
    body,
    createElement(tag) { created.push(String(tag).toLowerCase()); return makeListenerHost(tag); },
  });

  const created = [];

  const win = makeListenerHost('window');

  // ── the driven rAF ───────────────────────────────────────────────────────
  const queue = [];
  let schedules = 0;
  globalThis.requestAnimationFrame = (fn) => { schedules += 1; queue.push(fn); return queue.length; };

  globalThis.document = doc;
  globalThis.window = win;
  globalThis.addEventListener = win.addEventListener.bind(win);
  globalThis.innerWidth = 1000;
  globalThis.innerHeight = 800;

  // ── matchMedia: two live media objects the test can flip ─────────────────
  const media = {
    '(prefers-reduced-motion: reduce)': { matches: !!o.reducedMotion, _cbs: [] },
    '(prefers-reduced-transparency: reduce)': { matches: !!o.reducedTransparency, _cbs: [] },
  };
  for (const m of Object.values(media)) {
    m.addEventListener = (type, fn) => { if (type === 'change') m._cbs.push(fn); };
  }
  globalThis.matchMedia = (q) => media[q] || null;

  const api = {
    doc, docEl, body, win, writes, created, media, surface, offGlass, makeSurface,
    get schedules() { return schedules; },
    get pending() { return queue.length; },
    // Run every callback queued so far, stamping them as one animation frame.
    flush(ts) {
      frameNo += 1;
      const batch = queue.splice(0, queue.length);
      for (const fn of batch) fn(ts);
      return frameNo;
    },
    dispatch(host, type, ev) {
      const a = host.__listeners.get(type) || [];
      for (const fn of a.slice()) fn(ev || {});
    },
    // B-6: a pointermove now carries a target, because the target is what
    // decides where the write lands. Defaults to a node inside the default
    // surface — the ordinary case of a pointer travelling across glass.
    move(x, y, s) {
      const on = s === undefined ? surface : s;
      const target = on === null ? offGlass : on.__child;
      api.dispatch(doc, 'pointermove', { clientX: x, clientY: y, target });
    },
    moveOff(x, y) { api.move(x, y, null); },
    flipMedia(query, value) {
      const m = media[query];
      m.matches = value;
      for (const cb of m._cbs) cb({ matches: value });
    },
    writesInFrame(n) { return writes.filter((w) => w.frame === n); },
    // Every entry the transcript recorded against <html>. The B-6 gate is that
    // this is EMPTY for the entire life of every scenario.
    rootWrites() { return writes.filter((w) => w.where === 'root'); },
    setsInFrame(n) { return writes.filter((w) => w.frame === n && w.op === 'set'); },
    val(prop) { return docEl.style.getPropertyValue(prop); },
    sval(prop, s) { return (s || surface).style.getPropertyValue(prop); },
  };
  return api;
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 — fifty moves, ONE schedule, at most three writes
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: 50 pointermoves before a flush schedule exactly one rAF and write at most 3 properties', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  const before = dom.schedules;
  for (let i = 0; i < 50; i++) dom.move(100 + i * 3, 200 + i * 2);
  assert.equal(dom.schedules - before, 1, `50 moves must coalesce into ONE rAF schedule; got ${dom.schedules - before}`);
  assert.equal(dom.writes.length, 0, 'nothing is written before the frame runs');

  const f = dom.flush(0);
  const w = dom.writesInFrame(f);
  assert.ok(w.length <= 3, `at most three setProperty calls in the frame; got ${w.length}`);
  assert.ok(w.length > 0, 'the frame does write — the response arrives within one frame');
  const props = w.map((x) => x.prop).sort();
  for (const p of props) {
    assert.ok(
      ['--g-spec-x', '--g-spec-y', '--g-energy'].includes(p),
      `only the three origin/energy properties may be written; saw ${p}`,
    );
  }
  // B-6: and every one of them landed on the SURFACE, not on <html>.
  assert.deepEqual(dom.rootWrites(), [], 'nothing is ever written on <html>');
  for (const entry of w) {
    assert.equal(entry.where, 'lgA', `the write target is the glass surface; saw ${entry.where}`);
  }
  assert.notEqual(dom.sval('--g-spec-x'), '', 'the surface carries the live energy'); /* C3: lit = spec-x written (energy is not) */
  assert.equal(dom.val('--g-energy'), '0', "and the root keeps the stylesheet's own rest value");
});

/* ═══════════════════════════════════════════════════════════════════════════
   1b — B-6 · pointer travel writes on the surface and NEVER on <html>
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-6: a pointer travelling over a glass surface writes surface-only; the root is untouched', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  for (let f = 0; f < 6; f++) {
    for (let i = 0; i < 5; i++) dom.move(120 + f * 90 + i * 7, 90 + f * 70 + i * 5);
    dom.flush(f * 16);
  }

  assert.ok(dom.writes.length > 0, 'the travel did write');
  assert.deepEqual(
    dom.rootWrites(), [],
    `documentElement must receive no setProperty/removeProperty at all; got ${JSON.stringify(dom.rootWrites())}`,
  );
  assert.equal(dom.val('--g-spec-x'), '30%', "root keeps 00-base.css's declaration verbatim");
  assert.equal(dom.val('--g-spec-y'), '14%');
  assert.equal(dom.val('--g-energy'), '0');
  assert.ok(dom.sval('--g-spec-x').endsWith('%'), 'the surface is what carries the moving origin');
  assert.notEqual(dom.sval('--g-spec-x'), '', 'and the energy'); /* C3: lit = spec-x written (energy is not) */
});

/* ═══════════════════════════════════════════════════════════════════════════
   1c — B-6 · handoff between surfaces releases the outgoing one
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-6: crossing from one glass surface to another clears the first and writes only the second', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();
  const b = dom.makeSurface('lgB');

  dom.move(300, 240);
  dom.flush(0);
  assert.notEqual(dom.sval('--g-spec-x'), '', 'surface A is lit'); /* C3: lit = spec-x written (energy is not) */
  assert.equal(dom.sval('--g-energy', b), '', 'surface B is not');

  dom.move(700, 500, b);
  const f = dom.flush(16);
  // A is released — three removeProperty, nothing left inline.
  for (const p of ['--g-spec-x', '--g-spec-y', '--g-energy']) {
    assert.equal(dom.sval(p), '', `surface A released ${p} on handoff`);
  }
  const removals = dom.writesInFrame(f).filter((w) => w.op === 'remove');
  // C3: two properties now (spec-x/y) — --g-energy is no longer written.
  assert.equal(removals.length, 2, `exactly two removeProperty on handoff; got ${removals.length}`);
  assert.ok(removals.every((w) => w.where === 'lgA'), 'and both on the OUTGOING surface');
  // B is lit, with the full pair (nothing skipped by a stale deadband).
  const sets = dom.setsInFrame(f);
  assert.equal(sets.length, 2, `the incoming surface gets both written; got ${sets.length}`);
  assert.ok(sets.every((w) => w.where === 'lgB'), 'and all three on the INCOMING surface');
  assert.notEqual(dom.sval('--g-spec-x', b), ''); /* C3: lit = spec-x written (energy is not) */
  assert.deepEqual(dom.rootWrites(), [], 'still nothing on <html>');

  // Crossing A → B → A inside ONE frame is one handoff, not three.
  const beforeSchedules = dom.schedules;
  dom.move(310, 250, dom.surface);
  dom.move(720, 505, b);
  dom.move(320, 255, dom.surface);
  assert.equal(dom.schedules - beforeSchedules, 1, 'three crossings, one rAF');
  const f2 = dom.flush(32);
  const wheres = new Set(dom.writesInFrame(f2).map((w) => w.where));
  assert.deepEqual([...wheres].sort(), ['lgA', 'lgB'], 'exactly one outgoing and one incoming surface touched');
});

/* ═══════════════════════════════════════════════════════════════════════════
   1d — B-6 · off-glass travel decays and releases; nothing is left inline
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-6: moving off glass settles the surface to idle and REMOVES the override', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  dom.move(900, 700);
  dom.flush(0);
  assert.notEqual(dom.sval('--g-spec-x'), '', 'lit first'); /* C3: lit = spec-x written (energy is not) */

  dom.moveOff(20, 20);
  for (let i = 0; i < 20 && dom.pending > 0; i++) {
    const t = i * 16;
    dom.flush(t);
    if (t >= lo.SETTLE_MS) break;
  }
  for (const p of ['--g-spec-x', '--g-spec-y', '--g-energy']) {
    assert.equal(dom.sval(p), '', `${p} released back to the cascade, not written to idle`);
  }
  assert.deepEqual(dom.rootWrites(), [], 'and <html> still never written');
  assert.equal(dom.pending, 0, 'the settle loop self-terminated');
  assert.equal(lo.getLightOrigin().active, false);
});

/* ═══════════════════════════════════════════════════════════════════════════
   1e — B-6 · a surface mid-TRAVEL is not a candidate (materialize.js owns it)
   ═══════════════════════════════════════════════════════════════════════════ */

test('B-6: a surface materialize.js is driving (inline --g-recede) is skipped, not fought over', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  // materialize.js:309 writes --g-energy on a travelling surface and its
  // BORROWED release (:282-287) removes the whole set at settle. Two writers
  // on one element would clobber each other, so the light stands down.
  dom.surface.style.setProperty('--g-recede', '0.4');
  const base = dom.writes.length;
  for (let i = 0; i < 10; i++) dom.move(400 + i * 9, 300 + i * 7);
  dom.flush(0);
  const after = dom.writes.slice(base).filter((w) => w.prop !== '--g-recede');
  assert.deepEqual(after, [], `no write of ours onto a travelling surface; got ${JSON.stringify(after)}`);
  assert.deepEqual(dom.rootWrites(), [], 'and no fallback to <html> either');

  // Once the travel releases --g-recede the surface is available again.
  dom.surface.style.removeProperty('--g-recede');
  dom.move(500, 400);
  dom.flush(16);
  assert.notEqual(dom.sval('--g-spec-x'), '', 'available again after the travel settles'); /* C3: lit = spec-x written (energy is not) */
});

/* ═══════════════════════════════════════════════════════════════════════════
   2 — 60 events across 10 frames, no property written twice in one frame
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: across a 60-event / 10-frame simulation no property is written twice within one frame', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  let schedulesInSim = 0;
  const base = dom.schedules;
  for (let f = 0; f < 10; f++) {
    for (let i = 0; i < 6; i++) dom.move(50 + f * 40 + i * 5, 60 + f * 30 + i * 4);
    const n = dom.flush(f * 16);
    const w = dom.writesInFrame(n);
    const seen = new Set();
    for (const entry of w) {
      assert.ok(!seen.has(entry.prop), `${entry.prop} written twice inside frame ${n}`);
      seen.add(entry.prop);
    }
    assert.ok(w.length <= 3, `frame ${n} wrote ${w.length} properties`);
  }
  schedulesInSim = dom.schedules - base;
  assert.equal(schedulesInSim, 10, `exactly one schedule per frame of input; got ${schedulesInSim}`);
});

/* ═══════════════════════════════════════════════════════════════════════════
   3 — no filter/map regeneration: zero canvases, zero reachable glass exports
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: pointer motion creates no canvas and the module imports NO glass.js at all', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();
  for (let f = 0; f < 5; f++) {
    for (let i = 0; i < 8; i++) dom.move(30 * i + f, 20 * i + f);
    dom.flush(f * 16);
  }
  assert.equal(dom.created.length, 0, `no element of any kind is created by the writer; got ${dom.created.join(', ')}`);
  assert.ok(!dom.created.includes('canvas'), 'and specifically no canvas');

  // The cheapest possible proof that glassRefresh / glassSettle / glassScan /
  // rebuild / applyScale / makeDisplacementMap are unreachable: the module
  // does not import glass.js, so none of them is in scope to call. A name
  // grep alone would be defeated by the header prose, so the probe is scoped
  // to import statements plus a call-shape grep over non-comment lines.
  assert.ok(!/^\s*import[^\n]*glass\.js/m.test(SRC), 'light-origin.js imports no glass.js');
  assert.ok(!/\bfrom\s+['"][^'"]*glass\.js['"]/.test(SRC), 'no glass.js specifier anywhere');
  const code = SRC.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  for (const fn of ['glassRefresh', 'glassSettle', 'glassScan', 'rebuild', 'applyScale', 'makeDisplacementMap']) {
    assert.ok(
      !new RegExp(`\\b${fn}\\s*\\(`).test(code),
      `${fn}( must not appear in executable code`,
    );
  }

  // The exports surface, pinned.
  assert.equal(typeof lo.initLightOrigin, 'function');
  assert.equal(typeof lo.setLightOrigin, 'function');
  assert.equal(typeof lo.getLightOrigin, 'function');
  assert.equal(typeof lo.resetLightOrigin, 'function');
  assert.equal(lo.SETTLE_MS, 240);
  assert.equal(lo.IDLE_X, 30);
  assert.equal(lo.IDLE_Y, 14);
});

/* ═══════════════════════════════════════════════════════════════════════════
   4 — no layout thrash: getBoundingClientRect is absent from the pointer path
   ═══════════════════════════════════════════════════════════════════════════ */

function fnBody(name) {
  const start = SRC.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists in light-origin.js`);
  // brace-match from the first { after the signature
  let i = SRC.indexOf('{', start);
  let depth = 0;
  for (; i < SRC.length; i++) {
    if (SRC[i] === '{') depth++;
    else if (SRC[i] === '}') { depth--; if (depth === 0) return SRC.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces reading ${name}`);
}

test('U5.4: getBoundingClientRect appears nowhere in the pointermove path or the frame loop', async () => {
  // `_surfaceOf` joins the list: B-6 put a resolver on the pointer path, and
  // the whole point of resolving by SELECTOR is that it costs no layout.
  for (const name of ['onPointerMove', 'frame', 'write', 'driveTo', 'schedule', 'beginSettle',
    '_surfaceOf', 'clearSurface', 'clearAllSurfaces', 'adoptTarget', 'endSettleAtIdle']) {
    const body = fnBody(name);
    assert.ok(
      !/getBoundingClientRect/.test(body),
      `${name} must not measure layout; it does`,
    );
  }
  // The one legitimate measurement site, so the assertion above cannot pass
  // vacuously by the method having been removed from the module entirely.
  assert.ok(/getBoundingClientRect/.test(fnBody('onFocusIn')), 'focusin is the ONE rect-measuring path');
  // And no other listener types than the declared surface.
  for (const forbidden of ['mousemove', 'MutationObserver', "'scroll'", "'resize'"]) {
    const code = SRC.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.ok(!code.includes(forbidden), `the event surface must not include ${forbidden}`);
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   5 — the settle: home within the deadband by SETTLE_MS, loop self-terminates
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: a pointerleave settles to idle within the deadband by SETTLE_MS and the rAF loop stops', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  // Drive the light far from idle first.
  dom.move(950, 760);
  dom.flush(0);
  const lit = lo.getLightOrigin();
  assert.ok(lit.x > 90 && lit.y > 90, `the light actually travelled; got ${JSON.stringify(lit)}`);
  assert.equal(lit.active, true, 'and is energised');

  dom.dispatch(dom.docEl, 'pointerleave', {});
  // Drive frames at 16ms across the whole budget.
  let t = 0;
  for (let i = 0; i < 20 && dom.pending > 0; i++) {
    t = i * 16;
    dom.flush(t);
    if (t >= lo.SETTLE_MS) break;
  }
  // Give the loop one clear opportunity to reschedule past the budget.
  const schedulesAtEnd = dom.schedules;
  const st = lo.getLightOrigin();
  assert.ok(Math.abs(st.x - lo.IDLE_X) < 0.1, `x home within the deadband; got ${st.x}`);
  assert.ok(Math.abs(st.y - lo.IDLE_Y) < 0.1, `y home within the deadband; got ${st.y}`);
  assert.ok(st.energy < 0.001, `energy off; got ${st.energy}`);
  assert.equal(st.active, false, 'the light is no longer active');
  assert.equal(dom.pending, 0, 'the settle loop self-terminated — no frame is still queued');

  // Nothing further may be scheduled without new input.
  dom.flush(t + 16);
  assert.equal(dom.schedules, schedulesAtEnd, 'a permanently-running rAF would show up here');
  // B-6 (was: `dom.val('--g-spec-x') === '30.0%'` — the root written to idle).
  // Rest is the ABSENCE of the override now, so the pin is a pair: the surface
  // is released, and the root still carries the stylesheet's own declaration.
  assert.equal(dom.sval('--g-spec-x'), '', 'the surface released the origin back to the cascade');
  assert.equal(dom.sval('--g-spec-y'), '');
  assert.equal(dom.sval('--g-energy'), '');
  assert.equal(dom.val('--g-spec-x'), '30%', 'and <html> was never written at all');
  assert.equal(dom.val('--g-spec-y'), '14%');
  assert.deepEqual(dom.rootWrites(), []);
});

/* ═══════════════════════════════════════════════════════════════════════════
   6, 7, 8 — the three disablement gates: zero writes, rest values retained
   ═══════════════════════════════════════════════════════════════════════════ */

const GATES = [
  ['prefers-reduced-motion: reduce', { reducedMotion: true }],
  ['prefers-reduced-transparency: reduce', { reducedTransparency: true }],
  ['data-glass="off"', { dataGlass: 'off' }],
];

for (const [label, opts] of GATES) {
  test(`U5.4: under ${label}, 50 moves produce ZERO writes and the root keeps 30%/14%`, async () => {
    const dom = installDom(opts);
    const lo = await freshImport();
    lo.initLightOrigin();

    assert.equal(dom.writes.length, 0, 'init itself writes nothing when the gate is already closed');

    for (let i = 0; i < 50; i++) dom.move(100 + i * 5, 90 + i * 4);
    dom.flush(0);
    dom.dispatch(dom.docEl, 'pointerleave', {});
    dom.flush(16);
    dom.dispatch(dom.win, 'blur', {});
    dom.flush(32);

    assert.equal(dom.writes.length, 0, `no writes at all under ${label}; got ${JSON.stringify(dom.writes)}`);
    assert.equal(dom.val('--g-spec-x'), '30%', 'the stylesheet rest value is untouched');
    assert.equal(dom.val('--g-spec-y'), '14%');
    assert.equal(dom.val('--g-energy'), '0');
    assert.equal(dom.pending, 0, 'and no frame loop was started');
  });
}

/* ═══════════════════════════════════════════════════════════════════════════
   9 — window blur drives energy to 0 inside SETTLE_MS
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: window blur decays energy to 0 and the origin to idle within SETTLE_MS', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  dom.move(800, 600);
  dom.flush(0);
  assert.equal(lo.getLightOrigin().energy, 1, 'energised by the pointer');

  dom.dispatch(dom.win, 'blur', {});
  for (let i = 0; i < 20 && dom.pending > 0; i++) {
    const t = i * 16;
    dom.flush(t);
    if (t >= lo.SETTLE_MS) break;
  }
  assert.equal(lo.getLightOrigin().energy, 0, 'energy is fully off by the end of the budget');
  // B-6 (was: `dom.val('--g-energy') === '0.000'` — "and that landed on the
  // root"). A blur now RELEASES every surface it wrote, and the root is left
  // holding glass.js's own `--g-energy: 0`.
  assert.equal(dom.sval('--g-energy'), '', 'the surface released its energy override');
  assert.equal(dom.val('--g-energy'), '0', 'and the root is untouched at its declared rest value');
  assert.deepEqual(dom.rootWrites(), []);

  // A pointer event while blurred must NOT re-energise the light.
  dom.move(400, 300);
  dom.flush(300);
  assert.equal(lo.getLightOrigin().energy, 0, 'a blurred window does not re-energise on stray pointer input');

  // Window focus alone raises nothing; the NEXT pointer event does.
  dom.dispatch(dom.win, 'focus', {});
  assert.equal(lo.getLightOrigin().energy, 0, 'focus itself is silent — energy never rises spontaneously');
  dom.move(400, 300);
  dom.flush(316);
  assert.equal(lo.getLightOrigin().energy, 1, 'and rises on the next pointer event');
});

/* ═══════════════════════════════════════════════════════════════════════════
   10 — a LIVE media flip mid-session writes idle once, then goes silent
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: flipping prefers-reduced-motion mid-session writes idle exactly once, then nothing', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  dom.move(900, 700);
  dom.flush(0);
  assert.ok(dom.writes.length > 0, 'the light was live before the flip');

  const before = dom.writes.length;
  dom.flipMedia('(prefers-reduced-motion: reduce)', true);
  const flipWrites = dom.writes.slice(before);
  assert.ok(flipWrites.length > 0 && flipWrites.length <= 3, `idle parked once (<=3 props); got ${flipWrites.length}`);
  const flipped = new Set(flipWrites.map((w) => w.prop));
  assert.equal(flipped.size, flipWrites.length, 'no property touched twice by the flip');
  // B-6 (was: `dom.val(...)` === '30.0%' / '14.0%' / '0.000' — "parked on the
  // idle origin", i.e. the idle numbers WRITTEN onto the root). Parking is a
  // release now, so the flip is three removeProperty on the surface and, as
  // always, zero contact with <html>.
  assert.ok(flipWrites.every((w) => w.op === 'remove'), 'parking at rest is a release, not a write of 30%/14%/0');
  assert.ok(flipWrites.every((w) => w.where === 'lgA'), 'and it happens on the surface');
  assert.equal(dom.sval('--g-spec-x'), '', 'surface released');
  assert.equal(dom.sval('--g-spec-y'), '');
  assert.equal(dom.sval('--g-energy'), '');
  assert.equal(dom.val('--g-spec-x'), '30%', 'the root kept its own declaration through the flip');
  assert.equal(dom.val('--g-spec-y'), '14%');
  assert.equal(dom.val('--g-energy'), '0');
  assert.deepEqual(dom.rootWrites(), []);

  // Silence from here.
  const after = dom.writes.length;
  for (let i = 0; i < 50; i++) dom.move(100 + i * 5, 100 + i * 4);
  dom.flush(16);
  dom.dispatch(dom.docEl, 'pointerleave', {});
  dom.flush(32);
  assert.equal(dom.writes.length, after, 'no further writes after the gate closed');

  // A flip BACK does not spontaneously write either.
  dom.flipMedia('(prefers-reduced-motion: reduce)', false);
  assert.equal(dom.writes.length, after, 're-enabling writes nothing until real input arrives');
});

/* ═══════════════════════════════════════════════════════════════════════════
   11 — double init installs exactly one listener set
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: initLightOrigin is idempotent — a second call installs no second listener set', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  const counts = () => ({
    doc: dom.doc.__addCalls, docEl: dom.docEl.__addCalls, win: dom.win.__addCalls,
    move: (dom.doc.__listeners.get('pointermove') || []).length,
  });
  const first = counts();
  assert.equal(first.move, 1, 'exactly ONE pointermove listener');

  lo.initLightOrigin();
  lo.initLightOrigin();
  assert.deepEqual(counts(), first, 'repeat init added no listeners');

  // And one event still produces one schedule, not three.
  const base = dom.schedules;
  dom.move(500, 400);
  assert.equal(dom.schedules - base, 1, 'one event, one schedule');
  const f = dom.flush(0);
  assert.ok(dom.writesInFrame(f).length <= 3, 'and at most three writes');
});

/* ═══════════════════════════════════════════════════════════════════════════
   12 — delegation survives app.js:1286's wholesale innerHTML swap
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: the writer survives a full body.innerHTML replacement', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  dom.move(600, 400);
  dom.flush(0);
  const before = lo.getLightOrigin();
  assert.ok(before.energy === 1, 'live before the swap');

  // The renderer replaces everything under #app. Nothing this module holds is
  // an element inside that tree, so nothing is lost.
  dom.body.innerHTML = '<div id="app">fresh</div>';

  const base = dom.schedules;
  dom.move(200, 160);
  assert.equal(dom.schedules - base, 1, 'a post-swap pointermove still schedules');
  const f = dom.flush(16);
  assert.ok(dom.writesInFrame(f).length > 0, 'and still writes');
  const after = lo.getLightOrigin();
  assert.ok(Math.abs(after.x - 20) < 0.05, `origin tracks the new pointer; got x=${after.x}`);
  assert.ok(Math.abs(after.y - 20) < 0.05, `and on y; got y=${after.y}`);
  assert.equal(dom.doc.__addCalls, 4, 'no listener was reinstalled by the swap');
});

/* ═══════════════════════════════════════════════════════════════════════════
   13 — importable under plain node with no DOM at all
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: the module imports cleanly with no document and initLightOrigin returns null', async () => {
  const savedDoc = globalThis.document;
  const savedWin = globalThis.window;
  delete globalThis.document;
  delete globalThis.window;
  try {
    const lo = await freshImport();
    assert.equal(lo.initLightOrigin(), null, 'no DOM, no install');
    assert.equal(lo.resetLightOrigin(), null, 'and no reset');
    assert.deepEqual(lo.getLightOrigin(), { x: 30, y: 14, energy: 0, active: false });
  } finally {
    globalThis.document = savedDoc;
    globalThis.window = savedWin;
  }
});

/* ═══════════════════════════════════════════════════════════════════════════
   14 — focusin measures the .lg box ONCE and caches it
   ═══════════════════════════════════════════════════════════════════════════ */

test('U5.4: focusin resolves the origin against the nearest .lg ancestor and caches the measurement', async () => {
  const dom = installDom();
  const lo = await freshImport();
  lo.initLightOrigin();

  let surfaceMeasures = 0;
  let targetMeasures = 0;
  const focusWrites = [];
  const surface = {
    getBoundingClientRect() { surfaceMeasures++; return { left: 100, top: 100, width: 200, height: 100 }; },
    style: {
      _v: {},
      setProperty(k, v) { this._v[k] = v; focusWrites.push({ op: 'set', prop: k, value: v }); },
      removeProperty(k) { delete this._v[k]; focusWrites.push({ op: 'remove', prop: k }); },
      getPropertyValue(k) { return this._v[k] || ''; },
    },
  };
  // B-6: the resolver now matches `.lg[data-glass]` — glass.js mounts its
  // layers only there, so a bare `.lg` has no gloss for the light to sit on.
  const target = {
    closest: (sel) => (sel === '.lg[data-glass]' ? surface : null),
    getBoundingClientRect() { targetMeasures++; return { left: 150, top: 130, width: 40, height: 20 }; },
  };

  dom.dispatch(dom.doc, 'focusin', { target });
  dom.flush(0);
  const st = lo.getLightOrigin();
  // centre (170,140) inside a box at (100,100) 200x100 → 35% / 40%
  assert.ok(Math.abs(st.x - 35) < 0.01, `x is the element centre as % of the .lg box; got ${st.x}`);
  assert.ok(Math.abs(st.y - 40) < 0.01, `y likewise; got ${st.y}`);
  assert.equal(st.energy, 1, 'focus energises fully');
  assert.equal(surfaceMeasures, 1, 'the .lg box was measured once');
  assert.equal(targetMeasures, 1, 'and the target once');
  // B-6: the focus path writes on THAT surface, and nowhere else.
  assert.deepEqual(dom.rootWrites(), [], 'the focus path never writes on <html>');
  assert.notEqual(surface.style.getPropertyValue('--g-spec-x'), '', 'the focused surface carries the origin'); /* C3: energy is not written */
  assert.ok(focusWrites.length > 0 && focusWrites.every((w) => w.op === 'set'), 'three sets, no removes yet');

  dom.dispatch(dom.doc, 'focusin', { target });
  dom.flush(16);
  assert.equal(surfaceMeasures, 1, 'a repeat focus on the same element re-measures nothing');
  assert.equal(targetMeasures, 1);

  // A focus landing outside any .lg surface changes nothing.
  const base = dom.writes.length;
  dom.dispatch(dom.doc, 'focusin', { target: { closest: () => null } });
  dom.flush(32);
  assert.equal(dom.writes.length, base, 'focus outside a .lg surface is inert');
});
