// components/light-origin.js — the interactive light origin.
//
// Moves the glass specular origin (--g-spec-x / --g-spec-y) toward the pointer
// or the focused control through ONE rAF-coalesced, delegated writer, and
// settles it back to rest in under SETTLE_MS. Nothing here regenerates a
// filter or map, and nothing here imports glass.js (the only glass state it
// needs, data-glass="off", is read off <html>).
//
// Write target: the one `.lg[data-glass]` surface under the pointer/focus,
// never <html> — the consumers (.lg__gloss / .lg__rim) are inside that
// surface, and a write on <html> would invalidate style for the whole
// document. Rest is the ABSENCE of an override: the surface's inline
// properties are removed and the :root values (00-base.css) apply.
//
// Rules: at most one element written per frame; no getBoundingClientRect on
// the pointer path (viewport percentages; only focus measures, cached); no CSS
// transition on these properties (the settle is driven here); the rAF loop
// runs only while settling; listeners are delegated at document/window scope
// so they survive #app re-renders. Reduced motion, reduced transparency or
// matte glass disable every write (fail-closed). No import-time side effects.

/* ═══════════════════════════════════════════════════════════════════════════
   0 · ENVIRONMENT
   ═══════════════════════════════════════════════════════════════════════════ */

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;
const rootEl = () => (hasDom() ? document.documentElement : null);

function mq(query) {
  if (typeof matchMedia !== 'function') return null;
  try {
    return matchMedia(query);
  } catch (_e) {
    return null;
  }
}

function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

const hasRaf = () => typeof requestAnimationFrame === 'function';

/* ═══════════════════════════════════════════════════════════════════════════
   1 · CONSTANTS — rest values mirror 00-base.css's :root declarations
   ═══════════════════════════════════════════════════════════════════════════ */

/** Settle budget: "settles under roughly 240ms". */
export const SETTLE_MS = 240;

/** `--g-spec-x: 30%` in 00-base.css. */
export const IDLE_X = 30;

/** `--g-spec-y: 14%` in 00-base.css. */
export const IDLE_Y = 14;

/** Rest energy. Energy is internal state (getLightOrigin().energy/active);
    it is not written to CSS. */
export const IDLE_E = 0;

// Deadband in value units: 0.1 on X/Y is one step of the written decimal.
const DEADBAND = 0.1;
const E_DEADBAND = 0.001;

// Critically damped exponential approach: exp(-6) leaves ~0.25% of a full
// travel at SETTLE_MS, under the deadband; a hard snap closes the rest.
const DECAY = 6;

/* ═══════════════════════════════════════════════════════════════════════════
   2 · STATE
   ═══════════════════════════════════════════════════════════════════════════ */

let installed = false;

// Where the light is being ASKED to go (pointer / focus / programmatic).
let targetX = IDLE_X;
let targetY = IDLE_Y;
let targetE = IDLE_E;

// Where the light actually IS. Equal to the target outside a settle.
let curX = IDLE_X;
let curY = IDLE_Y;
let curE = IDLE_E;

// The last strings written on the active surface, so unchanged values are
// skipped. Reset on every handoff (a fresh surface has none set).
let wroteX = null;
let wroteY = null;

// `activeSurface` holds the inline override; `targetSurface` is where the
// handlers asked the light to go — the rAF adopts it, so crossing several
// surfaces in one frame is one handoff. `writtenSurfaces` lets a blur or
// pointerleave clear everything without walking the DOM.
let activeSurface = null;
let targetSurface = null;
const writtenSurfaces = new Set();

let rafQueued = false;

let settling = false;
let settleStart = null;   // set from the FIRST settle frame's own timestamp
let settleX = IDLE_X;
let settleY = IDLE_Y;
let settleE = IDLE_E;

// Window-blur latch: while blurred the light does not re-energise; window
// focus only clears the latch (it writes nothing).
let windowBlurred = false;

let mqMotion = null;
let mqTrans = null;
let wasDisabled = false;

// The one cached focus measurement.
let focusEl = null;
let focusPct = null;

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE GATE
   ═══════════════════════════════════════════════════════════════════════════ */

function disabled() {
  const root = rootEl();
  if (!root) return true;
  if (root.dataset && root.dataset.glass === 'off') return true;
  if (mqMotion && mqMotion.matches) return true;
  if (mqTrans && mqTrans.matches) return true;
  return false;
}

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE WRITE PASS — the only place setProperty is called
   ═══════════════════════════════════════════════════════════════════════════ */

const pct = (v) => `${v.toFixed(1)}%`;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

const PROPS = ['--g-spec-x', '--g-spec-y'];

/**
 * Drop one surface's inline override; the cascade supplies the rest state.
 */
function clearSurface(el) {
  writtenSurfaces.delete(el);
  if (!el || !el.style || typeof el.style.removeProperty !== 'function') return;
  for (const p of PROPS) el.style.removeProperty(p);
}

/** Clear every surface this module has written. Idempotent; usually empty. */
function clearAllSurfaces() {
  for (const el of Array.from(writtenSurfaces)) clearSurface(el);
  writtenSurfaces.clear();
  activeSurface = null;
  targetSurface = null;
  wroteX = wroteY = null;
}

/**
 * Adopt `targetSurface`, clearing the outgoing one. Called from the rAF only.
 */
function adoptTarget() {
  if (targetSurface === activeSurface) return;
  if (activeSurface) clearSurface(activeSurface);
  activeSurface = targetSurface;
  wroteX = wroteY = null;
}

// Only properties whose formatted value changed are written, on one element.
function write() {
  const el = activeSurface;
  if (!el || !el.style) return 0;
  let n = 0;
  const sx = pct(curX);
  if (sx !== wroteX) { el.style.setProperty('--g-spec-x', sx); wroteX = sx; n++; }
  const sy = pct(curY);
  if (sy !== wroteY) { el.style.setProperty('--g-spec-y', sy); wroteY = sy; n++; }
  if (n) writtenSurfaces.add(el);
  return n;
}

// Entering a disabled state, and the end of a settle: park at rest once (a
// clear). Deliberately bypasses `disabled()`.
function writeIdleOnce() {
  curX = targetX = settleX = IDLE_X;
  curY = targetY = settleY = IDLE_Y;
  curE = targetE = settleE = IDLE_E;
  settling = false;
  settleStart = null;
  clearAllSurfaces();
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE SINGLE rAF — coalescing and settle share one loop
   ═══════════════════════════════════════════════════════════════════════════ */

// One coalescing flag: many pointermoves in a frame schedule once.
function schedule() {
  if (rafQueued) return;
  if (!hasRaf()) { frame(); return; }
  rafQueued = true;
  requestAnimationFrame(frame);
}

function frame(ts) {
  rafQueued = false;
  if (disabled()) { settling = false; settleStart = null; return; }

  if (!settling) {
    // Live path: adopt the coalesced target and write. Nothing is scheduled
    // after — the loop is idle between inputs.
    adoptTarget();
    curX = targetX; curY = targetY; curE = targetE;
    write();
    return;
  }
  // A settle animates the surface it started on; a pointer that left the glass
  // watches THIS surface decay rather than handing it to a neighbour.

  const t0 = Number.isFinite(ts) ? ts : nowMs();
  if (settleStart === null) settleStart = t0;
  const elapsed = Math.max(0, t0 - settleStart);

  if (elapsed >= SETTLE_MS) {
    // Budget spent: snap (a clear, not a written idle value) and stop.
    endSettleAtIdle();
    return;
  }

  const k = Math.exp(-DECAY * (elapsed / SETTLE_MS));
  curX = IDLE_X + (settleX - IDLE_X) * k;
  curY = IDLE_Y + (settleY - IDLE_Y) * k;
  curE = IDLE_E + (settleE - IDLE_E) * k;

  const arrived = Math.abs(curX - IDLE_X) < DEADBAND
    && Math.abs(curY - IDLE_Y) < DEADBAND
    && Math.abs(curE - IDLE_E) < E_DEADBAND;

  if (arrived) {
    endSettleAtIdle();
    return;
  }

  write();
  schedule();
}

/**
 * The one terminal of a settle: state goes home and every written surface is
 * released back to the cascade.
 */
function endSettleAtIdle() {
  curX = IDLE_X; curY = IDLE_Y; curE = IDLE_E;
  settling = false; settleStart = null;
  targetX = IDLE_X; targetY = IDLE_Y; targetE = IDLE_E;
  clearAllSurfaces();
}

function beginSettle() {
  if (disabled()) return;
  if (settling) return;              // already returning; do not restart the clock
  if (curX === IDLE_X && curY === IDLE_Y && curE === IDLE_E) {
    // Home in value terms, but a surface may still hold an inline override.
    endSettleAtIdle();
    return;
  }
  settling = true;
  settleStart = null;
  settleX = curX; settleY = curY; settleE = curE;
  if (!hasRaf()) { writeIdleOnce(); return; }   // no frames available: snap
  schedule();
}

function driveTo(x, y, e) {
  targetX = clamp(x, 0, 100);
  targetY = clamp(y, 0, 100);
  targetE = clamp(e, 0, 1);
  settling = false;
  settleStart = null;
  schedule();
}

/* ═══════════════════════════════════════════════════════════════════════════
   6 · HANDLERS
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * The surface under a pointer/focus event: one closest() match, no layout
 * read. A surface mid-travel (materialize.js owns its inline --g-recede for
 * exactly the travel) is skipped, so the two modules never write one element.
 */
function _surfaceOf(node) {
  if (!node || typeof node.closest !== 'function') return null;
  const el = node.closest('.lg[data-glass]');
  if (!el) return null;
  if (el.style && typeof el.style.getPropertyValue === 'function'
    && el.style.getPropertyValue('--g-recede')) return null;
  return el;
}

function onPointerMove(e) {
  if (disabled() || windowBlurred || !e) return;
  // Off glass there is nothing to light: decay home and release.
  const surface = _surfaceOf(e.target);
  if (!surface) { beginSettle(); return; }
  // Viewport percentages, no layout read. The gradients resolve the
  // percentage against their own box, so the surface as write target changes
  // only which element is invalidated.
  const w = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 0;
  const h = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 0;
  if (!w || !h) return;
  const cx = Number(e.clientX);
  const cy = Number(e.clientY);
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return;
  targetSurface = surface;
  driveTo((cx / w) * 100, (cy / h) * 100, 1);
}

function onPointerAway() {
  if (disabled()) return;
  beginSettle();
}

function onFocusIn(e) {
  if (disabled() || windowBlurred || !e) return;
  const t = e.target;
  if (!t || typeof t.closest !== 'function') return;
  // Same resolver as the pointer path. `[data-glass]` is required: only
  // mounted surfaces have the gloss and rim the light is expressed on.
  const surface = _surfaceOf(t);
  if (!surface) return;

  // Reuse the measurement for a repeat focus on the same control.
  if (t !== focusEl || !focusPct) {
    if (typeof surface.getBoundingClientRect !== 'function'
      || typeof t.getBoundingClientRect !== 'function') return;
    const box = surface.getBoundingClientRect();
    const r = t.getBoundingClientRect();
    if (!box || !r || !(box.width > 0) || !(box.height > 0)) return;
    focusEl = t;
    focusPct = {
      x: ((r.left + r.width / 2) - box.left) / box.width * 100,
      y: ((r.top + r.height / 2) - box.top) / box.height * 100,
    };
  }
  targetSurface = surface;
  driveTo(focusPct.x, focusPct.y, 1);
}

function onFocusOut() {
  if (disabled()) return;
  focusEl = null;
  focusPct = null;
  beginSettle();
}

function onWindowBlur() {
  windowBlurred = true;
  if (disabled()) return;
  // Energy decays and the origin returns to idle within SETTLE_MS.
  beginSettle();
}

// Clears the latch only; energy rises again on the next pointer/focus.
function onWindowFocus() {
  windowBlurred = false;
}

function onMediaChange() {
  const now = disabled();
  // A frame already queued is not cancelled: it sees disabled() and returns.
  // Clearing rafQueued from outside would open a double-schedule window.
  if (now && !wasDisabled) writeIdleOnce();
  wasDisabled = now;
}

/* ═══════════════════════════════════════════════════════════════════════════
   7 · PUBLIC SURFACE
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Install the delegated pointer/focus writer. Idempotent; null without a DOM.
 */
export function initLightOrigin(_opts) {
  if (!hasDom()) return null;
  if (installed) return getLightOrigin();
  installed = true;

  mqMotion = mq('(prefers-reduced-motion: reduce)');
  mqTrans = mq('(prefers-reduced-transparency: reduce)');
  for (const m of [mqMotion, mqTrans]) {
    if (!m) continue;
    if (typeof m.addEventListener === 'function') m.addEventListener('change', onMediaChange);
    else if (typeof m.addListener === 'function') m.addListener(onMediaChange);
  }
  // Seed the latch without writing: booting disabled leaves the stylesheet's
  // rest values untouched.
  wasDisabled = disabled();

  // Six delegated listeners, none per-element.
  document.addEventListener('pointermove', onPointerMove, { passive: true, capture: true });
  document.documentElement.addEventListener('pointerleave', onPointerAway, { passive: true });
  document.addEventListener('pointercancel', onPointerAway, { passive: true, capture: true });
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
  }

  return getLightOrigin();
}

/**
 * Drive the origin programmatically, through the same rAF and gate. Moves the
 * light on whichever surface currently owns the override; with none, only the
 * state moves.
 */
export function setLightOrigin(xPct, yPct, energy) {
  if (!hasDom() || disabled()) return getLightOrigin();
  const x = Number(xPct);
  const y = Number(yPct);
  const e = Number(energy);
  driveTo(
    Number.isFinite(x) ? x : IDLE_X,
    Number.isFinite(y) ? y : IDLE_Y,
    Number.isFinite(e) ? e : 0,
  );
  return getLightOrigin();
}

/** The live state. `active` means the moving light is currently expressed. */
export function getLightOrigin() {
  return { x: curX, y: curY, energy: curE, active: curE > E_DEADBAND };
}

/**
 * Snap home immediately: cancel any settle and release every surface. While
 * disabled only the state is reset.
 */
export function resetLightOrigin() {
  if (!hasDom()) return null;
  focusEl = null;
  focusPct = null;
  if (disabled()) {
    curX = targetX = settleX = IDLE_X;
    curY = targetY = settleY = IDLE_Y;
    curE = targetE = settleE = IDLE_E;
    settling = false;
    settleStart = null;
    // Nothing is written while disabled; clearing keeps "reset leaves no
    // override" true unconditionally.
    clearAllSurfaces();
    return getLightOrigin();
  }
  writeIdleOnce();
  return getLightOrigin();
}
