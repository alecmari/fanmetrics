// screens/today/drag.js — pointer drag + the FLIP engine every board mutation
// routes through (U-20, M9/M10).
//
// PORTED FROM TODAY-REFINED.html PART 7 (:7642-7690, `flip`) and PART 9
// (:7921-8199, the 278-line drag).
//
// ── THREE PHASES, PLUS CANCEL ───────────────────────────────────────────────
//   DOWN   handle pointerdown → ARMED, not started (r18-motion hysteresis):
//          the drag starts once the pointer has travelled 10px from the
//          pointerdown point (lib/physics.js DRAG_SLOP_PX), and it TRACKS FROM
//          THAT POINT — the grab offset is the pointerdown's, so the card
//          catches up with the full 10px instead of jumping or losing it.
//          card pointerdown → 250ms LONG-PRESS timer, cancelled by >10px of
//          drift (the same slop) or an early pointerup, so a click on a "why?"
//          inside a widget is never stolen by the drag. (Below ~200ms it fires
//          on taps; above ~300ms it feels broken.)
//          On start: capture the pointer, build a FIXED-POSITION CLONE at the
//          widget's exact rect, turn the original into a dashed placeholder.
//   MOVE   hit-test the pointer against the SETTLED GRID MODEL — including the
//          empty slots. A hit on a different index splices the array and
//          re-orders THE REAL DOM NODES (never innerHTML), so node identity
//          survives and FLIP animates the displacement.
//   UP     SPRING the clone into the settled cell, starting from the
//          finger's release velocity (last ~80ms of pointer history, coalesced
//          events included), driven by rAF timestamps — never a fixed-duration
//          ease, which cannot take a starting velocity and jolts. Then remove
//          it, restore the placeholder, flash the landing site 700ms, persist.
//          While held, the clone RUBBER-BANDS past the board's edges.
//   CANCEL pointercancel restores the order captured at pickup. A CANCELLED
//          GESTURE IS NOT A DROP, so it must not commit one.
//
// ── WHY HIT-TESTING USES THE MODEL, NOT LIVE RECTS ─────────────────────────
// During a FLIP the real rects are mid-glide (`getBoundingClientRect` includes
// the inverted transforms), so testing them makes the floor move under a
// stationary pointer — commit, repack, re-hit, commit back, at pointermove
// frequency: THE SHAKE. Computed grid tracks are layout, not transform; they
// already describe where everything WILL settle, which is exactly what a drop
// target means.
//
// ── THE POST-COMMIT TRAVEL GATE ────────────────────────────────────────────
// A commit repacks the grid, which can put a DIFFERENT cell under a pointer
// that has not moved (holes shift, sizes differ). GEOMETRY MOVING IS NOT
// INTENT. Until the pointer itself travels 16px, no second commit — this is
// what makes a still hand hold a still board.
//
// Every motion constant collapses under `prefers-reduced-motion`: FLIP bails
// entirely, the lift/flight/settle are skipped, and the mutation is instant.
// The release additionally SNAPS (no physics) under the Instant and Reduced
// motion profiles, and never bounces under Calm (lib/physics.js physicsMode).

import { pack, hitIndexAt } from './pack.js';
import { indexOfIid, titleOfItem, itemOf, cloneItems } from './board.js';
import {
  createVelocityTracker, pastSlop, rubberBandClamp, settleRelease, DRAG_SLOP_PX,
} from '../../lib/physics.js';

export const FLIP_MS = 220;
export const FLIP_EASE = 'cubic-bezier(.2,.7,.3,1)';
const LONG_PRESS_MS = 250;
const COMMIT_TRAVEL_PX = 16;
const TARGET_MS = 360;
const FLASH_MS = 760;

function reducedMotion() {
  try {
    return !!(globalThis.matchMedia && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) { return false; }
}

/**
 * flip(boardEl, mutate) — capture rects before the mutation, apply inverted
 * transforms, then animate to identity.
 *
 * EVERY reflow on this board goes through here: reorder, size cycle, add,
 * remove, reset, column-count change, knob change. Bails entirely under
 * reduced motion, which is the whole accommodation — there is no second,
 * quieter animation to fall back to.
 */
export function flip(boardEl, mutate) {
  if (!boardEl || typeof boardEl.getBoundingClientRect !== 'function') { mutate(); return; }
  const before = new Map();
  Array.prototype.forEach.call(boardEl.children, (el) => {
    if (el.dataset && el.dataset.wid) before.set(el.dataset.wid, el.getBoundingClientRect());
  });

  mutate();

  if (reducedMotion()) return;

  const moving = [];
  Array.prototype.forEach.call(boardEl.children, (el) => {
    const id = el.dataset && el.dataset.wid;
    if (!id) return;
    const b = before.get(id);
    if (!b) return; // newly added — handled by the drop-in animation
    const a = el.getBoundingClientRect();
    if (!a.width || !a.height) return;
    const dx = b.left - a.left;
    const dy = b.top - a.top;
    const sx = b.width / a.width;
    const sy = b.height / a.height;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5
      && Math.abs(sx - 1) < 0.004 && Math.abs(sy - 1) < 0.004) return;
    el.style.transformOrigin = 'top left';
    el.style.transition = 'none';
    // A size change scales the card during the tween, which distorts its text
    // for ~220ms. That is the standard FLIP trade and it is preferred here over
    // a reflow-per-frame layout animation, which would jank a 14-widget board.
    el.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + sx + ',' + sy + ')';
    moving.push(el);
  });
  if (!moving.length) return;

  const raf = globalThis.requestAnimationFrame;
  const run = () => {
    moving.forEach((el) => {
      el.style.transition = 'transform ' + FLIP_MS + 'ms ' + FLIP_EASE;
      el.style.transform = '';
    });
  };
  if (typeof raf === 'function') raf(() => raf(run)); else run();
  setTimeout(() => {
    moving.forEach((el) => {
      el.style.transition = '';
      el.style.transform = '';
      el.style.transformOrigin = '';
    });
  }, FLIP_MS + 60);
}

// ── gesture state ───────────────────────────────────────────────────────────

let drag = null;
let pressTimer = null;
let pressCand = null;
let grabCand = null; // a grip pointerdown waiting for DRAG_SLOP_PX of travel
let settling = null; // the in-flight release spring's controller
let bound = null; // { board, api }

export function isDragging() { return !!drag; }

function nodeOf(board, iid) {
  if (!board || typeof board.querySelector !== 'function') return null;
  return board.querySelector('[data-wid="' + String(iid).replace(/["\\]/g, '\\$&') + '"]');
}

function buildClone(el, rect) {
  const doc = el.ownerDocument || globalThis.document;
  const wrap = doc.createElement('div');
  wrap.id = 'dragwrap';
  const inner = doc.createElement('div');
  inner.className = 'draginner';
  const copy = el.cloneNode(true);
  copy.classList.remove('ghost', 'flash', 'dropin');
  copy.style.gridColumn = '';
  copy.style.gridRow = '';
  copy.style.width = rect.width + 'px';
  copy.style.height = rect.height + 'px';
  copy.style.opacity = '1';
  copy.style.transform = '';
  copy.style.transition = '';
  inner.appendChild(copy);
  wrap.appendChild(inner);
  wrap.style.transform = 'translate3d(' + rect.left + 'px,' + rect.top + 'px,0)';
  doc.body.appendChild(wrap);
  const raf = globalThis.requestAnimationFrame;
  if (!reducedMotion() && typeof raf === 'function') raf(() => wrap.classList.add('lift'));
  else wrap.classList.add('lift');
  return wrap;
}

/**
 * gridGeom(board) → the SETTLED track geometry, read from computed style.
 * The board itself never transforms, so its own rect is trustworthy even
 * mid-FLIP.
 */
function gridGeom(board) {
  const cs = globalThis.getComputedStyle(board);
  const rect = board.getBoundingClientRect();
  const cw = String(cs.gridTemplateColumns || '').split(' ').map(parseFloat).filter((n) => !Number.isNaN(n));
  const rh = String(cs.gridTemplateRows || '').split(' ').map(parseFloat).filter((n) => !Number.isNaN(n));
  const gx = parseFloat(cs.columnGap) || 0;
  const gy = parseFloat(cs.rowGap) || 0;
  const xs = [rect.left + (parseFloat(cs.paddingLeft) || 0)];
  const ys = [rect.top + (parseFloat(cs.paddingTop) || 0)];
  cw.forEach((w, i) => xs.push(xs[i] + w + gx));
  rh.forEach((h, i) => ys.push(ys[i] + h + gy));
  return { cw, rh, xs, ys };
}

/** The settled viewport rect of the item at index i, derived from the model. */
function settledRectOf(board, packed, i) {
  if (!packed || !packed.placed[i]) return null;
  const p = packed.placed[i];
  const g = gridGeom(board);
  if (p.c + p.w > g.cw.length || p.r + p.h > g.rh.length) return null;
  const left = g.xs[p.c];
  const top = g.ys[p.r];
  return {
    left,
    top,
    width: g.xs[p.c + p.w - 1] + g.cw[p.c + p.w - 1] - left,
    height: g.ys[p.r + p.h - 1] + g.rh[p.r + p.h - 1] - top,
  };
}

function hitIndex(board, packed, itemCount, x, y) {
  if (!packed) return -1;
  const g = gridGeom(board);
  let c = -1;
  let r = -1;
  for (let i = 0; i < g.cw.length; i += 1) if (x >= g.xs[i] && x <= g.xs[i] + g.cw[i]) { c = i; break; }
  for (let i = 0; i < g.rh.length; i += 1) if (y >= g.ys[i] && y <= g.ys[i] + g.rh[i]) { r = i; break; }
  if (c < 0 || r < 0) return -1; // in a gap or off the board
  return hitIndexAt(packed, r, c, itemCount);
}

/**
 * reorderTo(to) — splice the model, then MOVE the real nodes.
 *
 * `appendChild` MOVES an existing node rather than recreating it, which is why
 * FLIP has stable elements to invert. Empty slots are geometry, not content, so
 * they are rebuilt wholesale each time.
 */
function reorderTo(to) {
  const { board, api } = bound;
  const items = api.getItems();
  const from = indexOfIid(items, drag.id);
  if (from < 0 || to < 0 || to === from || to >= items.length) return;

  flip(board, () => {
    const moved = items.splice(from, 1)[0];
    items.splice(to, 0, moved);
    const cols = api.cols();
    const packed = pack(items, cols);
    api.setPacked(packed);
    items.forEach((it, i) => {
      const el = nodeOf(board, it.iid);
      if (!el) return;
      const p = packed.placed[i];
      el.style.gridColumn = (p.c + 1) + ' / span ' + p.w;
      el.style.gridRow = (p.r + 1) + ' / span ' + p.h;
      board.appendChild(el);
    });
    Array.prototype.forEach.call(board.querySelectorAll('.slot'), (s) => s.remove());
    if (api.editing()) {
      const doc = board.ownerDocument || globalThis.document;
      packed.holes.forEach((h) => {
        const s = doc.createElement('div');
        s.className = 'slot';
        s.style.gridColumn = (h.c + 1) + ' / span 1';
        s.style.gridRow = (h.r + 1) + ' / span 1';
        s.innerHTML = '<span>empty slot</span>';
        board.appendChild(s);
      });
    }
  });

  drag.moved = true;
  const g = nodeOf(board, drag.id);
  if (g) { g.classList.add('hot'); setTimeout(() => g.classList.remove('hot'), TARGET_MS); }
  api.say(drag.title + ' moved to position ' + (to + 1) + ' of ' + items.length + '.');
}

export function startDrag(iid, ev) {
  if (!bound || drag) return;
  const { board, api } = bound;
  if (!api.editing()) return;
  const el = nodeOf(board, iid);
  if (!el) return;
  // A previous release still springing home lands NOW: the release is
  // interruptible, and two clones would share #dragwrap.
  if (settling) settling.finish();
  api.closeCfg(); // the sheet is anchored to a node about to move
  api.suppressPopovers(true);
  const rect = el.getBoundingClientRect();
  const wrap = buildClone(el, rect);
  el.classList.add('ghost');
  const item = itemOf(api.getItems(), iid);
  drag = {
    id: iid,
    pointerId: ev.pointerId,
    offX: ev.clientX - rect.left,
    offY: ev.clientY - rect.top,
    wrap,
    index: indexOfIid(api.getItems(), iid),
    moved: false,
    commitAt: null,
    title: item ? titleOfItem(item) : '',
    order: cloneItems(api.getItems()), // snapshot for pointercancel
    pos: { x: rect.left, y: rect.top }, // the clone's DISPLAYED position
    size: { w: rect.width, h: rect.height },
    tracker: createVelocityTracker(),
  };
  drag.tracker.addEvent(ev);
  try { ev.target.setPointerCapture(ev.pointerId); drag.captureTarget = ev.target; } catch (_) { /* not capturable */ }
  try { board.ownerDocument.body.style.userSelect = 'none'; } catch (_) { /* no body */ }
  try { board.ownerDocument.body.classList.add('dragging'); } catch (_) { /* no body */ }
  api.say('Picked up ' + drag.title + '.');
}

/**
 * The clone's displayed position for a pointer at (x, y): 1:1 inside the
 * board, RUBBER-BANDED past its edges (c = 0.55 against the viewport, the
 * UIKit stretch), so the card resists leaving the board instead of stopping
 * dead or sailing off. Hit-testing still reads the raw pointer.
 */
function clonePosition(board, x, y) {
  let r = null;
  try { r = board.getBoundingClientRect(); } catch (_) { r = null; }
  const rawX = x - drag.offX;
  const rawY = y - drag.offY;
  if (!r || !r.width || !r.height) return { x: rawX, y: rawY };
  const vw = globalThis.innerWidth || r.width;
  const vh = globalThis.innerHeight || r.height;
  return {
    x: rubberBandClamp(rawX, r.left, r.right - drag.size.w, vw),
    y: rubberBandClamp(rawY, r.top, r.bottom - drag.size.h, vh),
  };
}

function moveDrag(ev) {
  if (!drag || !bound) return;
  const { board, api } = bound;
  drag.tracker.addEvent(ev);
  drag.pos = clonePosition(board, ev.clientX, ev.clientY);
  drag.wrap.style.transform = 'translate3d(' + drag.pos.x + 'px,' + drag.pos.y + 'px,0)';
  if (drag.commitAt) {
    const dx = ev.clientX - drag.commitAt.x;
    const dy = ev.clientY - drag.commitAt.y;
    if (Math.sqrt(dx * dx + dy * dy) < COMMIT_TRAVEL_PX) return;
  }
  const items = api.getItems();
  const to = hitIndex(board, api.getPacked(), items.length, ev.clientX, ev.clientY);
  if (to >= 0 && to !== indexOfIid(items, drag.id)) {
    drag.commitAt = { x: ev.clientX, y: ev.clientY };
    reorderTo(to);
  }
}

export function endDrag(ev, cancelled) {
  if (!drag || !bound) return;
  const { board, api } = bound;
  const d = drag;
  drag = null;
  try { board.ownerDocument.body.style.userSelect = ''; } catch (_) { /* no body */ }
  try { board.ownerDocument.body.classList.remove('dragging'); } catch (_) { /* no body */ }
  try {
    if (d.captureTarget && d.captureTarget.releasePointerCapture) {
      d.captureTarget.releasePointerCapture(d.pointerId);
    }
  } catch (_) { /* already released */ }
  api.suppressPopovers(false);

  if (cancelled && d.moved) {
    // A CANCELLED GESTURE IS NOT A DROP. Put the order back exactly as it was.
    flip(board, () => { api.setItems(d.order); api.rerenderBoard(); });
    api.say('Move cancelled. ' + d.title + ' returned to its original position.');
  }

  const el = nodeOf(board, d.id);
  const reduced = reducedMotion();
  const finish = () => {
    d.wrap.remove();
    if (el) {
      el.classList.remove('ghost');
      if (!cancelled && !reduced) {
        el.classList.add('flash');
        setTimeout(() => el.classList.remove('flash'), FLASH_MS);
      }
    }
    if (!cancelled) {
      api.save();
      // One undo entry per drop (1.9 Plan D Task 2): the order at pick-up.
      if (d.moved && typeof api.moved === 'function') api.moved(d.order, d.id, d.title);
    }
    // A resize that arrived mid-drag was refused (never repack under a live
    // gesture); honour it now that the gesture is over, or the board stays
    // packed for a column count the window no longer has.
    api.repackIfNeeded();
  };
  if (reduced || !el) { finish(); return; }

  // The target rect comes from the MODEL, not the element: a drop within 220ms
  // of the last commit would otherwise aim at a rect still mid-FLIP and visibly
  // land short of where the widget settles.
  const r = settledRectOf(board, api.getPacked(), indexOfIid(api.getItems(), d.id))
    || el.getBoundingClientRect();
  d.wrap.style.transition = 'none';
  d.wrap.classList.remove('lift');
  // HAND OFF THE VELOCITY. The spring starts where the clone is and moving the
  // way the finger was; a cancel (no release event) or a pause before letting
  // go starts it from rest. Instant / Reduced profiles snap (settleRelease).
  const v = (ev && Number.isFinite(ev.timeStamp)) ? d.tracker.velocity(ev.timeStamp) : { x: 0, y: 0 };
  const put = (p) => { d.wrap.style.transform = 'translate3d(' + p[0] + 'px,' + p[1] + 'px,0)'; };
  let landed = false;
  let ctl = null;
  const land = () => {
    if (landed) return;
    landed = true;
    if (ctl && settling === ctl) settling = null;
    finish();
  };
  ctl = settleRelease({
    from: [d.pos.x, d.pos.y],
    to: [r.left, r.top],
    velocity: [v.x, v.y],
    onFrame: put,
    onDone: land,
  }).controller;
  if (!landed) settling = ctl;
}

export function cancelDrag() { if (drag) endDrag(null, true); }

// ── binding ─────────────────────────────────────────────────────────────────

let windowBound = false;

/**
 * bindTrayDrag(boardEl, api) — WCAG 2.5.7 (Dragging Movements): rearranging a
 * dashboard is not "essential" dragging, so every drag has a click equivalent.
 * The "+" button appends; the tray row itself can be dragged onto a position.
 *
 * Split out of `bindBoardDrag` and stamped separately because the two nodes
 * have DIFFERENT lifetimes: `rerenderDock()` replaces the whole dock (and with
 * it `#tray`) without replacing the board, so the tray must be re-bindable on a
 * call where the board is already bound.
 */
function bindTrayDrag(boardEl, api) {
  const tray = boardEl.ownerDocument
    ? boardEl.ownerDocument.getElementById('tray')
    : null;
  if (!tray || tray.__saTrayDragBound === true) return;
  tray.__saTrayDragBound = true;

  tray.addEventListener('pointerdown', (e) => {
    if (e.target.closest('[data-action="add"], [data-action="traysize"]')) return;
    const row = e.target.closest('.trow');
    if (!row) return;
    const tpl = row.dataset.trayTpl;
    if (!tpl || !api.canAdd(tpl)) return;
    const start = { x: e.clientX, y: e.clientY };
    const pid = e.pointerId;
    // The gesture belongs to ONE pointer and must die with it: without the
    // pointercancel/blur teardown, an interrupted tray drag left a live
    // handler that could add a widget from an unrelated movement much later.
    const teardown = () => {
      globalThis.removeEventListener('pointermove', onMove);
      globalThis.removeEventListener('pointerup', onEnd);
      globalThis.removeEventListener('pointercancel', onEnd);
      globalThis.removeEventListener('blur', teardown);
    };
    function onMove(ev) {
      if (ev.pointerId !== pid) return;
      if (!pastSlop(ev.clientX - start.x, ev.clientY - start.y)) return;
      teardown();
      const r = boardEl.getBoundingClientRect();
      const inside = ev.clientX >= r.left && ev.clientX <= r.right
        && ev.clientY >= r.top && ev.clientY <= r.bottom;
      const at = inside
        ? Math.max(0, hitIndex(boardEl, api.getPacked(), api.getItems().length, ev.clientX, ev.clientY))
        : api.getItems().length;
      // optimize-16 · U14: a dragged row lands at the size its picker shows.
      api.addWidget(tpl, at, row.dataset.traySize || undefined);
    }
    function onEnd(ev) { if (ev.pointerId === undefined || ev.pointerId === pid) teardown(); }
    globalThis.addEventListener('pointermove', onMove);
    globalThis.addEventListener('pointerup', onEnd);
    globalThis.addEventListener('pointercancel', onEnd);
    globalThis.addEventListener('blur', teardown);
  });
}

/**
 * bindBoardDrag(boardEl, api) — attach to THIS board node.
 *
 * `#app.innerHTML` is swapped wholesale on every render, so the board node is a
 * new element each pass. The window-level listeners are bound ONCE and read the
 * current binding; only the per-node `pointerdown` is re-attached, which is why
 * this is called from the board island's `onAdopt` rather than at import.
 *
 * IDEMPOTENT PER NODE. It has TWO callers on the same node — the island's
 * `onAdopt` (a fresh node every render) and `setEditing` (the SAME node, on
 * every edit toggle) — so the per-node listeners are stamped and re-checked.
 * Without the stamp each edit toggle added a second `pointerdown` listener to
 * the live board, and every subsequent press armed one long-press timer per
 * duplicate. The `bound` pointer is refreshed unconditionally, before the
 * stamp check, because the window-level listeners read it and the api handed
 * in is what they must act through.
 *
 * `api`: { getItems, setItems, getPacked, setPacked, cols, editing,
 *          rerenderBoard, save, say, closeCfg, repackIfNeeded,
 *          suppressPopovers, addWidget, canAdd }
 */
export function bindBoardDrag(boardEl, api) {
  if (!boardEl || !api) return;
  bound = { board: boardEl, api };

  if (boardEl.__saBoardDragBound === true) { bindTrayDrag(boardEl, api); return; }
  boardEl.__saBoardDragBound = true;

  boardEl.addEventListener('pointerdown', (e) => {
    if (!api.editing() || drag) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const grab = e.target.closest('[data-action="grab"]');
    if (grab) {
      // ARMED, not started: the window pointermove starts it past the slop.
      e.preventDefault();
      grabCand = { id: grab.dataset.wid, x: e.clientX, y: e.clientY, ev: e, pid: e.pointerId };
      return;
    }
    if (e.target.closest('.wtool')) return; // size / remove keep their click
    const card = e.target.closest('.wcard');
    if (!card) return;
    // The long press is owned by ONE pointer: a second finger's tap must not
    // cancel the first finger's pending press.
    pressCand = { id: card.dataset.wid, x: e.clientX, y: e.clientY, ev: e, pid: e.pointerId };
    pressTimer = setTimeout(() => {
      if (pressCand) { startDrag(pressCand.id, pressCand.ev); pressCand = null; }
    }, LONG_PRESS_MS);
  });

  bindTrayDrag(boardEl, api);

  if (windowBound) return;
  windowBound = true;

  globalThis.addEventListener('pointermove', (e) => {
    if (pressCand && e.pointerId === pressCand.pid) {
      if (pastSlop(e.clientX - pressCand.x, e.clientY - pressCand.y, DRAG_SLOP_PX)) {
        clearTimeout(pressTimer);
        pressCand = null; // it was a scroll, not a press
      }
    }
    if (grabCand && e.pointerId === grabCand.pid && !drag) {
      if (pastSlop(e.clientX - grabCand.x, e.clientY - grabCand.y, DRAG_SLOP_PX)) {
        // Start from the POINTERDOWN (its offset into the card), then move to
        // where the pointer is now: the card covers the slop, it never jumps.
        const c = grabCand;
        grabCand = null;
        startDrag(c.id, c.ev);
      }
    }
    // Only the pointer that started the drag may steer it — a second touch
    // finger is a bystander, not a co-pilot.
    if (drag && e.pointerId === drag.pointerId) { e.preventDefault(); moveDrag(e); }
  }, { passive: false });

  globalThis.addEventListener('pointerup', (e) => {
    if (grabCand && e.pointerId === grabCand.pid) grabCand = null; // a click, not a drag
    if (!pressCand || e.pointerId === pressCand.pid) { clearTimeout(pressTimer); pressCand = null; }
    if (!drag || e.pointerId === drag.pointerId) endDrag(e, false);
  });
  globalThis.addEventListener('pointercancel', (e) => {
    if (grabCand && e.pointerId === grabCand.pid) grabCand = null;
    if (!pressCand || e.pointerId === pressCand.pid) { clearTimeout(pressTimer); pressCand = null; }
    if (!drag || e.pointerId === drag.pointerId) endDrag(e, true);
  });
  // A dropped pointer (window blur, context menu, tab switch) must not leave a
  // clone stranded on screen with the board in a half-moved state.
  globalThis.addEventListener('blur', () => {
    clearTimeout(pressTimer);
    pressCand = null;
    grabCand = null;
    if (drag) endDrag(null, true);
  });
}

export function resetDragForTest() {
  if (settling) settling.cancel();
  drag = null; pressCand = null; grabCand = null; settling = null; bound = null; clearTimeout(pressTimer);
  windowBound = false;
}
