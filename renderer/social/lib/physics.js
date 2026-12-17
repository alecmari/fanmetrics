// lib/physics.js — release-18 motion unit (r18-motion): the shared physics for
// DRAG-DRIVEN surfaces.
//
// The app already has fire-and-forget motion: CSS linear() spring curves, the
// motion profiles (profile.js) and Reduce Motion handling. What CSS cannot do
// is take a STARTING VELOCITY — a linear() curve has a fixed duration and
// starts from rest, so a drag that ends mid-flick visibly jolts into an ease.
// Everything a drag surface needs to hand the finger's momentum on lives here:
//
//   rubberBand(x, d, c)        the iOS hyperbolic stretch past a limit
//   rubberBandClamp(v, …)      a value held inside [min, max] with that stretch
//   project(v, r)              how far a flick travels after release
//   appleSpring(dur, bounce)   Apple's two-number spring → { stiffness, damping, mass }
//   stepSpring(state, …, dt)   one semi-implicit Euler step on REAL elapsed time
//   springSettled(state, to)   the "done" test (no waiting on the tail)
//   snapTarget(pos, v, ts, r)  the nearest snap target to the PROJECTED position
//   decideRelease(pos, v, o)   dismiss-or-snap for a sheet with detents
//   createVelocityTracker()    pointer velocity over the last ~80 ms, coalesced
//   pastSlop(dx, dy)           the 10px drag hysteresis
//   physicsMode(env)           'snap' | 'calm' | 'standard' | 'flowing'
//   releaseSpring(mode)        the spring a release uses under that profile
//   animateSpring(opts)        an rAF driver (timestamps, never per-frame steps)
//   settleRelease(opts)        the whole release: snap, or spring with velocity
//
// Sources (fluid-feel field guide, "Springs" and "Gestures"): the rubber band
// and the projection are the community-measured UIKit formulas (c = 0.55,
// r = 0.998 normal / 0.99 paging); the spring mapping is Apple's documented
// SwiftUI one (Spring(duration: 0.5, bounce: 0.3) → k 157.9, c 17.6).
//
// PURE except physicsMode/animateSpring/settleRelease, which read the
// environment (matchMedia, html[data-motion], requestAnimationFrame) LATE and
// through an injectable `env`, so the tests can drive every branch.

const TAU = Math.PI * 2;

/** The UIKit rubber-band constant. */
export const RUBBER_BAND_C = 0.55;
/** Deceleration per millisecond: normal scrolling, and anything that pages. */
export const DECEL_NORMAL = 0.998;
export const DECEL_FAST = 0.99;
/** A drag starts only after this much travel from pointerdown (guide: 10 pt). */
export const DRAG_SLOP_PX = 10;
/** How much pointer history a release velocity is read from. */
export const VELOCITY_WINDOW_MS = 80;

// The integrator's largest step. 1/240 s keeps semi-implicit Euler both stable
// and within a fraction of a pixel of the analytic solution for every spring
// the app uses, at 60, 120 or an irregular frame rate.
const MAX_SUBSTEP_S = 1 / 240;
// A frame gap longer than this (a background tab, a debugger pause) is treated
// as this long, so a resumed animation finishes its motion instead of
// teleporting through it in one step.
const MAX_FRAME_S = 1 / 15;

function finite(n, fallback = 0) {
  return Number.isFinite(n) ? n : fallback;
}

/**
 * rubberBand(x, d, c) — the displayed offset for an overscroll of `x` px
 * against a dimension `d` (usually the viewport): (1 − 1/(x·c/d + 1))·d,
 * written as x·d·c / (d + c·|x|). Sign follows x. It approaches but never
 * reaches d, and for small x it is ≈ c·x.
 */
export function rubberBand(x, d, c = RUBBER_BAND_C) {
  const xx = finite(x);
  if (xx === 0 || !(d > 0) || !(c > 0)) return 0;
  const a = Math.abs(xx);
  const out = (a * d * c) / (d + c * a);
  return xx < 0 ? -out : out;
}

/**
 * rubberBandClamp(value, min, max, d, c) — `value` unchanged inside the range,
 * rubber-banded past either end. A range with max < min collapses to min.
 */
export function rubberBandClamp(value, min, max, d, c = RUBBER_BAND_C) {
  const v = finite(value);
  const lo = finite(min);
  const hi = Math.max(lo, finite(max, lo));
  if (v < lo) return lo + rubberBand(v - lo, d, c);
  if (v > hi) return hi + rubberBand(v - hi, d, c);
  return v;
}

/**
 * project(v, r) — the distance (px) a release at `v` px/s travels if its
 * velocity is multiplied by `r` every millisecond: (v/1000)·r/(1−r).
 * project(1000) = 499 px at the normal rate, 99 px at the paging rate.
 */
export function project(v, r = DECEL_NORMAL) {
  const vv = finite(v);
  if (!(r > 0 && r < 1)) return 0;
  return (vv / 1000) * r / (1 - r);
}

/**
 * appleSpring(duration, bounce) → { stiffness, damping, mass } (mass 1).
 *   stiffness = (2π / duration)²
 *   damping   = 4π(1 − bounce) / duration          for bounce ≥ 0
 * For bounce < 0 (overdamped) the damping ratio is 1/(1 + bounce), i.e.
 *   damping   = 4π / (duration · (1 + bounce)).
 * (The field guide prints `4π/(duration + 4π·bounce)` for that branch; it goes
 * negative for ordinary durations, so the ratio form is used — both agree at
 * bounce 0.) bounce is clamped to (−0.95, 0.95).
 */
export function appleSpring(duration = 0.5, bounce = 0) {
  const d = duration > 0 && Number.isFinite(duration) ? duration : 0.5;
  const b = Math.max(-0.95, Math.min(0.95, finite(bounce)));
  const stiffness = (TAU / d) ** 2;
  const damping = b >= 0 ? (2 * TAU * (1 - b)) / d : (2 * TAU) / (d * (1 + b));
  return { stiffness, damping, mass: 1 };
}

/**
 * stepSpring(state, target, spring, dt) → { x, v } — advance a damped spring
 * by `dt` SECONDS of real time with semi-implicit (symplectic) Euler:
 *   a = (−k·(x − target) − c·v) / m;  v += a·h;  x += v·h
 * sub-stepped at ≤ 1/240 s, so the result does not depend on the frame rate.
 * Pure: returns a new state.
 */
export function stepSpring(state, target, spring, dt) {
  let x = finite(state && state.x);
  let v = finite(state && state.v);
  const t = finite(target);
  const k = finite(spring && spring.stiffness);
  const c = finite(spring && spring.damping);
  const m = spring && spring.mass > 0 ? spring.mass : 1;
  let remaining = Math.min(Math.max(0, finite(dt)), MAX_FRAME_S);
  while (remaining > 1e-9) {
    const h = Math.min(MAX_SUBSTEP_S, remaining);
    const a = (-k * (x - t) - c * v) / m;
    v += a * h;
    x += v * h;
    remaining -= h;
  }
  return { x, v };
}

/** True once the spring is within `posEps` px of the target and slower than `velEps` px/s. */
export function springSettled(state, target, posEps = 0.5, velEps = 12) {
  return Math.abs(finite(state && state.x) - finite(target)) <= posEps
    && Math.abs(finite(state && state.v)) <= velEps;
}

/**
 * snapTarget(pos, v, targets, r) → the target nearest to the PROJECTED
 * position pos + project(v, r) (null for an empty list). Paging surfaces pass
 * DECEL_FAST.
 */
export function snapTarget(pos, v, targets, r = DECEL_NORMAL) {
  if (!Array.isArray(targets) || !targets.length) return null;
  const projected = finite(pos) + project(v, r);
  let best = null;
  let bestD = Infinity;
  for (const t of targets) {
    if (!Number.isFinite(t)) continue;
    const dd = Math.abs(t - projected);
    if (dd < bestD) { bestD = dd; best = t; }
  }
  return best;
}

/**
 * decideRelease(pos, v, { detents, dismissAt, r }) → { action, target, projected }
 * for a sheet whose offset GROWS toward dismissal (0 = fully open). Project
 * the release; if the projection reaches `dismissAt` the sheet dismisses,
 * otherwise it snaps to the nearest detent. A flick toward dismissal from
 * well above the threshold therefore still dismisses, and a slow drag past it
 * that is being pulled back does not.
 */
export function decideRelease(pos, v, opts = {}) {
  const r = opts.r > 0 && opts.r < 1 ? opts.r : DECEL_NORMAL;
  const projected = finite(pos) + project(v, r);
  const detents = Array.isArray(opts.detents) && opts.detents.length ? opts.detents : [0];
  if (Number.isFinite(opts.dismissAt) && projected >= opts.dismissAt) {
    return { action: 'dismiss', target: opts.dismissAt, projected };
  }
  return { action: 'snap', target: snapTarget(pos, v, detents, r), projected };
}

/** The 10px hysteresis: has the pointer travelled far enough to be a drag? */
export function pastSlop(dx, dy, slop = DRAG_SLOP_PX) {
  return Math.hypot(finite(dx), finite(dy)) > slop;
}

/**
 * createVelocityTracker(windowMs) — pointer velocity (px/s) from the last
 * ~80 ms of history, never from the last frame alone. `addEvent` expands
 * `getCoalescedEvents()` when the UA offers it, so a 120 Hz trackpad's
 * in-between samples count. `velocity(now)` reads the window ending at `now`
 * (the release event's timeStamp): a pointer that stopped before letting go
 * has no samples there and reads as zero — a deliberate stop is not a flick.
 */
export function createVelocityTracker(windowMs = VELOCITY_WINDOW_MS) {
  let samples = [];
  const prune = (now) => {
    const cut = now - windowMs;
    while (samples.length && samples[0].t < cut) samples.shift();
  };
  return {
    reset() { samples = []; },
    add(x, y, t) {
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return;
      const last = samples[samples.length - 1];
      if (last && t < last.t) return; // out-of-order sample
      samples.push({ x, y, t });
      prune(t);
    },
    addEvent(ev) {
      if (!ev) return;
      let list = null;
      try { list = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : null; } catch (_) { list = null; }
      const evs = list && list.length ? list : [ev];
      for (const e of evs) this.add(e.clientX, e.clientY, e.timeStamp);
    },
    velocity(now) {
      if (!samples.length) return { x: 0, y: 0 };
      const end = Number.isFinite(now) ? Math.max(now, samples[samples.length - 1].t) : samples[samples.length - 1].t;
      const inWin = samples.filter((s) => s.t >= end - windowMs);
      if (inWin.length < 2) return { x: 0, y: 0 };
      const a = inWin[0];
      const b = inWin[inWin.length - 1];
      const dt = (b.t - a.t) / 1000;
      if (!(dt > 0.004)) return { x: 0, y: 0 };
      return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
    },
    get size() { return samples.length; },
  };
}

/**
 * physicsMode(env) → 'snap' | 'calm' | 'standard' | 'flowing'.
 * 'snap' (no physics, land at once) under prefers-reduced-motion and under
 * the Instant and Reduced motion profiles (html[data-motion]). Read late.
 */
export function physicsMode(env) {
  const w = (env && env.window) || globalThis;
  const doc = (env && env.document) || w.document || globalThis.document || null;
  try {
    if (typeof w.matchMedia === 'function' && w.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'snap';
  } catch (_) { /* unreadable query: allow motion */ }
  let profile = '';
  try {
    const root = doc && doc.documentElement;
    profile = root && root.getAttribute ? String(root.getAttribute('data-motion') || '') : '';
  } catch (_) { profile = ''; }
  if (profile === 'instant' || profile === 'reduced') return 'snap';
  if (profile === 'calm' || profile === 'flowing') return profile;
  return 'standard';
}

// Apple: start at 100% damping and add overshoot only when a gesture with
// momentum drove the motion (Music's Now Playing: 80% damping on a swipe
// dismissal). A release IS such a gesture, so Standard carries a small
// settle; Calm never bounces.
const RELEASE_SPRINGS = Object.freeze({
  calm: Object.freeze({ duration: 0.5, bounce: 0 }),
  standard: Object.freeze({ duration: 0.38, bounce: 0.12 }),
  flowing: Object.freeze({ duration: 0.45, bounce: 0.2 }),
});

/** The spring a drag release uses under `mode` (null under 'snap'). */
export function releaseSpring(mode) {
  if (mode === 'snap') return null;
  const p = RELEASE_SPRINGS[mode] || RELEASE_SPRINGS.standard;
  return appleSpring(p.duration, p.bounce);
}

/**
 * animateSpring({ from, to, velocity, spring, onFrame, onDone, env }) —
 * N-dimensional spring driven by requestAnimationFrame TIMESTAMPS (dt is the
 * real gap between frames, so 120 Hz and 60 Hz trace the same path). `from`,
 * `to`, `velocity` are equal-length number arrays (velocity in units/s).
 * onFrame(values) each frame; the last call is exactly `to`, then onDone().
 * Returns { cancel(), finish() }: cancel stops without onDone; finish jumps
 * to the end and calls onDone (an interrupted release must still land).
 * Without requestAnimationFrame it lands synchronously.
 */
export function animateSpring(opts) {
  const to = opts.to.slice();
  const st = opts.from.map((x, i) => ({ x, v: finite(opts.velocity && opts.velocity[i]) }));
  const spring = opts.spring;
  const onFrame = typeof opts.onFrame === 'function' ? opts.onFrame : () => {};
  const onDone = typeof opts.onDone === 'function' ? opts.onDone : () => {};
  const w = (opts.env && opts.env.window) || globalThis;
  const raf = typeof w.requestAnimationFrame === 'function' ? w.requestAnimationFrame.bind(w) : null;
  const caf = typeof w.cancelAnimationFrame === 'function' ? w.cancelAnimationFrame.bind(w) : null;
  const maxMs = opts.maxMs > 0 ? opts.maxMs : 2000;
  let handle = null;
  let last = null;
  let elapsed = 0;
  let over = false;

  const land = () => {
    if (over) return;
    over = true;
    if (handle != null && caf) caf(handle);
    handle = null;
    onFrame(to.slice());
    onDone();
  };
  if (!raf || !spring) { land(); return { cancel() {}, finish() {} }; }

  const tick = (ts) => {
    if (over) return;
    handle = null;
    const now = finite(ts, last == null ? 0 : last + 16.67);
    if (last != null) {
      const dtMs = Math.max(0, now - last);
      elapsed += dtMs;
      for (let i = 0; i < st.length; i += 1) st[i] = stepSpring(st[i], to[i], spring, dtMs / 1000);
    }
    last = now;
    if (st.every((s, i) => springSettled(s, to[i])) || elapsed >= maxMs) { land(); return; }
    onFrame(st.map((s) => s.x));
    handle = raf(tick);
  };
  handle = raf(tick);
  return {
    cancel() { over = true; if (handle != null && caf) caf(handle); handle = null; },
    finish: land,
  };
}

/**
 * settleRelease({ from, to, velocity, onFrame, onDone, env }) → 'snap' | 'spring'
 * plus the controller. Under 'snap' (Reduce Motion, Instant, Reduced) it lands
 * synchronously: one onFrame(to), then onDone — no physics, no frames. Every
 * other profile springs from where the finger let go, carrying its velocity.
 */
export function settleRelease(opts) {
  const mode = physicsMode(opts.env);
  const spring = releaseSpring(mode);
  const ctl = animateSpring({ ...opts, spring });
  return { mode: spring ? 'spring' : 'snap', profile: mode, controller: ctl };
}
