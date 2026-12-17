// components/materialize.js — source-anchored arrival/dismissal of summoned
// surfaces, and immediate press feedback.
//
// A travel is a POSITION ON A PATH, u ∈ [0, 1] (0 = collapsed onto the source,
// 1 = at rest), and every channel is a pure function of u. So dismissal is
// the same path reversed, and an interruption continues from the current u —
// never cancel-and-restart, never a jump. Nothing here writes pointer-events,
// disabled or inert: a surface mid-travel stays clickable.
//
// Coupled channels:
//   scale       inline transform: scale() about the source anchor;
//   diffusion   --g-blur → the lens's feGaussianBlur@stdDeviation (live attr);
//   refraction  --g-refract → feDisplacementMap@scale (live attr);
//   shadow      --g-ctx-shadow, the context multiplier 96-glass.css reads;
//   plus --g-recede and opacity (on glass surfaces, the layers fade instead).
// The travel is a transform, so the layout box and the displacement-map key
// never move and no map is regenerated. Every inline override is removed at
// the end; resting values are read once, at travel start.
//
// Never animates width/height/position/padding/margin/filter/backdrop-filter,
// and declares no CSS transition. Durations come from motion tokens on the
// surface (an unresolvable token → 0ms → the single-application path), so
// motion profiles apply for free. Focus handling is the caller's, via
// opts.onStart (fires synchronously at travel start).
//
// DESIGN-1.6 §3.2 (unit 1.7, 2026-09-25):
//   open   grows from the source rect on the SNAPPY spring (palette: smooth,
//          sheets: sheet), scale .92 → 1 about the anchor; the layers fade in
//          over the first 40% of the travel; displacement and blur ramp from
//          0 to their resting values (attributes only, via glass.js).
//   close  opacity-led, 150ms (--dur-overlay-close): the layers are gone by
//          60% of it while the geometry contracts on the exit curve.
//   Reduce Motion (the 'fade' motion plan): no scale and no optics ramp — the
//          surface arrives at rest optics and only fades, over 150ms.
//   Instant (the 'none' plan): one state application.
//   Interruptible in every mode: a new travel continues from the visible u
//   and the visible opacity.

import { glassRefresh, glassRefreshTravel, setGlassExpanding } from './glass.js';
import { motionAllowed } from '../core/view-transitions.js';

/* ═══════════════════════════════════════════════════════════════════════════
   0 · DAMPING
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * CRITICAL is the default for every menu and popover: the snappy spring,
 * bounce 0 — monotone, ends AT rest. SETTLE is the palette's OPEN travel
 * (app.js TRANSIENT_SURFACES): since DESIGN-1.6 §3.1 every opening spring has
 * bounce 0, so SETTLE no longer overshoots — it selects the longer SMOOTH
 * spring instead (2026-09-25). MOMENTUM (one rebound) is reserved for a
 * momentum-driven gesture; none exists yet, so it has no call sites. Every
 * close path stays CRITICAL (exits are never elastic).
 * tests/u59-transient-family.test.js pins that scoping.
 */
export const DAMPING = { CRITICAL: 'critical', MOMENTUM: 'momentum', SETTLE: 'settle' };

/**
 * The bounce-0 spring of DESIGN-1.6 §3.1, as a function of normalised time
 * p ∈ [0, 1] where 1 is the CSS duration (the settle time to 0.2%). A
 * critically damped spring is self-similar in settle times, so every bounce-0
 * token (snappy, smooth, sheet, glide) shares this one curve — the same curve
 * 00-base.css samples into `--spring`. SPRING_K = ω₀·T = 2π·(T/d) ≈ 8.6 for
 * the whole family (snappy 2π·0.34/0.25, smooth 2π·0.48/0.35, …). Monotone,
 * never above 1, and exactly 1 at p = 1.
 */
export const SPRING_K = 8.6;
const SPRING_END = 1 - Math.exp(-SPRING_K) * (1 + SPRING_K);
export const springAt = (p) => {
  if (!(p > 0)) return 0;
  if (p >= 1) return 1;
  const a = SPRING_K * p;
  return (1 - Math.exp(-a) * (1 + a)) / SPRING_END;
};

/* CRITICAL — the snappy/smooth/sheet spring above. */
const easeCritical = springAt;

/* The exit curve, mirroring --ease-exit (an ease-in: 0.4, 0, 1, 1). A tiny
 * Bézier solve so the JS close and the CSS exits share one shape. Monotone,
 * E(0)=0, E(1)=1. */
const EXIT_P1 = [0.4, 0];
const EXIT_P2 = [1, 1];
const bez = (t, a, b) => 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t;
const easeExit = (p) => {
  if (!(p > 0)) return 0;
  if (p >= 1) return 1;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (bez(mid, EXIT_P1[0], EXIT_P2[0]) < p) lo = mid; else hi = mid;
  }
  return bez((lo + hi) / 2, EXIT_P1[1], EXIT_P2[1]);
};

/* MOMENTUM — one restrained rebound (Penner back-out). */
const easeMomentum = (p) => {
  const c = 1.70158;
  const q = p - 1;
  return 1 + q * q * ((c + 1) * q + c);
};

const easingFor = (damping, dir) => {
  if (dir === 'out') return easeExit;
  if (damping === DAMPING.MOMENTUM) return easeMomentum;
  return easeCritical;
};

/* Which spring an arrival rides (§3.2): menus and popovers snappy, the palette
 * smooth, sheets sheet. opts.spring names it outright; otherwise SETTLE (the
 * palette's open) means smooth and everything else snappy. */
const SPRING_TOKENS = {
  // 1.9 F3: five speeds. A menu or popover opens in --dur-fast (120ms, §5.4);
  // the palette and sheets are arrivals, --dur-slow (280ms).
  snappy: '--dur-fast',
  smooth: '--dur-slow',
  sheet: '--dur-slow',
};
function openDurToken(o) {
  if (o.durVar) return o.durVar;
  if (o.spring && SPRING_TOKENS[o.spring]) return SPRING_TOKENS[o.spring];
  return o.damping === DAMPING.SETTLE ? SPRING_TOKENS.smooth : SPRING_TOKENS.snappy;
}

/* The layers fade over the first 40% of an arrival and are gone by 60% of a
 * dismissal (opacity-led close). */
const FADE_IN_SHARE = 0.4;
const FADE_OUT_SHARE = 0.6;

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE PATH
   Source-end values are FRACTIONS of the resting value (a tier at 20px and one
   at 8px travel the same proportion). Scale is the one bare number: a surface
   arrives from 92% of its size, never from nothing (that reads as a fade).
   ═══════════════════════════════════════════════════════════════════════════ */

const SOURCE = {
  scale: 0.92,     // never zero — arriving from nothing reads as a fade
  opacity: 0,
  blurF: 0,        // §3.2: feGaussianBlur@stdDeviation ramps 0 → rest
  refractF: 0,     // §3.2: feDisplacementMap@scale ramps 0 → rest
  shadow: 0.30,    // multiplier into --g-ctx-shadow (rest is identity, 1)
};
/* Auxiliaries at the SOURCE end; both return to 0 (identity) at rest.
 * energy is reported in onFrame only; it is not written to CSS. */
const TRAVEL = { energy: 1, recede: 0.35 };

/** Every channel as a pure function of u. */
/**
 * Material leads, geometry follows: only `scale` rides a u past 1 (SETTLE);
 * the material channels clamp their share to [0, 1] and hold at rest.
 * A no-op for CRITICAL, whose E(p) never exceeds 1.
 */
/*
 * A caller may pass an explicit material progress (uMatOverride), decoupled
 * from the geometric one, so SETTLE's material ramp is not finished while the
 * geometry is still oscillating. Clamped to [0, 1]; without it the behaviour
 * is the clamp of u itself.
 */
/*
 * Opacity is NOT a function of u (2026-09-25): it has its own clock (the first
 * 40% of an arrival, the first 60% of a dismissal) so a close can be
 * opacity-led while the geometry still contracts. The caller passes it as
 * `opacity`; without one it follows the material progress as before.
 */
function pathAt(u, rest, uMatOverride, opacityOverride) {
  const lerp = (a, b, t) => a + (b - a) * t;
  const raw = (uMatOverride == null || !Number.isFinite(uMatOverride)) ? u : uMatOverride;
  const uMat = raw < 0 ? 0 : (raw > 1 ? 1 : raw);
  const op = (opacityOverride == null || !Number.isFinite(opacityOverride))
    ? lerp(SOURCE.opacity, 1, uMat)
    : clamp(opacityOverride, 0, 1);
  return {
    u,
    scale: lerp(SOURCE.scale, 1, u),
    opacity: op,
    blur: rest.blur * lerp(SOURCE.blurF, 1, uMat),
    refract: rest.refract * lerp(SOURCE.refractF, 1, uMat),
    shadow: lerp(SOURCE.shadow, 1, uMat),
    energy: (1 - uMat) * TRAVEL.energy,
    recede: (1 - uMat) * TRAVEL.recede,
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   2 · ENVIRONMENT — read late (never at module scope): the test harness
   installs its DOM after import.
   ═══════════════════════════════════════════════════════════════════════════ */

const hasDom = () => typeof document !== 'undefined' && !!document;

/* The §3.4 motion plan: 'full' | 'fade' (Reduce Motion) | 'none' (Instant). */
function motionKind() {
  try {
    const plan = motionAllowed();
    return plan && plan.kind ? plan.kind : 'full';
  } catch (_) {
    return 'full';
  }
}

function now() {
  const p = typeof performance !== 'undefined' ? performance : null;
  return p && typeof p.now === 'function' ? p.now() : Date.now();
}

function raf(fn) {
  if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(fn);
  return null;
}

function caf(id) {
  if (id != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
}

function computed(el) {
  if (typeof getComputedStyle !== 'function' || !el) return null;
  try { return getComputedStyle(el); } catch (_) { return null; }
}

function cssNum(el, prop, fallback) {
  const cs = computed(el);
  if (!cs) return fallback;
  const v = parseFloat(cs.getPropertyValue(prop));
  return Number.isFinite(v) ? v : fallback;
}

/**
 * A duration token in ms ('0.16s', '160ms', '0s'). Unresolvable → 0, which
 * routes to the single-application path; there is no invented fallback.
 */
function readDurMs(el, prop) {
  const cs = computed(el);
  if (!cs) return 0;
  const raw = String(cs.getPropertyValue(prop) || '').trim();
  if (!raw) return 0;
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return 0;
  // 1.9 F3: Instant's speeds are 0.001ms (so transitionend still fires);
  // anything under a millisecond is no motion at all.
  const ms = /ms\s*$/i.test(raw) ? n : n * 1000;
  return ms < 1 ? 0 : ms;
}

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE ANCHOR — reuse popover.js positionPopover's answer (data-beak and
   --beak-pos) when present; otherwise the source rect; otherwise the centre.
   ═══════════════════════════════════════════════════════════════════════════ */

function anchorFor(surface, sourceRect) {
  const box = (surface && typeof surface.getBoundingClientRect === 'function')
    ? surface.getBoundingClientRect() : null;
  const w = (box && box.width) || surface.offsetWidth || 0;
  const h = (box && box.height) || surface.offsetHeight || 0;

  const beak = surface.getAttribute && surface.getAttribute('data-beak');
  if (beak === 'up' || beak === 'down') {
    const x = cssNum(surface, '--beak-pos', w / 2);
    return { x: clamp(x, 0, w), y: beak === 'up' ? 0 : h, from: 'beak' };
  }

  if (sourceRect && Number.isFinite(sourceRect.left) && box) {
    const cx = sourceRect.left + (sourceRect.width || 0) / 2 - box.left;
    const cy = sourceRect.top + (sourceRect.height || 0) / 2 - box.top;
    return { x: clamp(cx, 0, w), y: clamp(cy, 0, h), from: 'rect' };
  }

  // No source: the surface's own centre — still one coherent arrival.
  return { x: w / 2, y: h / 2, from: 'centre' };
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE RECORD — one per surface (WeakMap); `u` is all an interruption needs.
   ═══════════════════════════════════════════════════════════════════════════ */

const _rec = typeof WeakMap === 'function' ? new WeakMap() : null;

const recordOf = (surface) => (_rec && surface ? _rec.get(surface) || null : null);

/** Is this surface mid-travel right now? */
export function isTraveling(surface) {
  const rec = recordOf(surface);
  return !!(rec && rec.running);
}

/**
 * Resting blur/refraction, read ONCE per travel before any inline override —
 * a per-frame read would read back this module's own writes.
 */
function restOf(surface) {
  return {
    blur: cssNum(surface, '--g-blur', 0),
    refract: cssNum(surface, '--g-refract', 1.3),
  };
}

/* The engine tokens this module borrows, listed once for applyFrame/release. */
const BORROWED = ['--g-blur', '--g-refract', '--g-ctx-shadow', '--g-recede'];

function release(surface) {
  if (!surface || !surface.style) return;
  for (const p of BORROWED) surface.style.removeProperty(p);
  surface.style.removeProperty('--mat-o');
  if (surface.removeAttribute) surface.removeAttribute('data-mat-fade');
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · ONE FRAME — write the channels, then push --g-blur/--g-refract into the
   travelling subtree's live filter attributes (glassRefreshTravel). Zero
   displacement maps and zero canvases per open/close cycle.
   ═══════════════════════════════════════════════════════════════════════════ */

function applyFrame(rec, u, uMat, opacity) {
  const s = rec.surface;
  const f = pathAt(u, rec.rest, uMat, opacity);

  s.style.transformOrigin = `${rec.anchor.x}px ${rec.anchor.y}px`;
  s.style.transform = `scale(${f.scale.toFixed(5)})`;
  // Backdrop-root trap: an ancestor with opacity < 1 roots the backdrop, so
  // the lens could only sample the surface itself and would pop in at settle.
  // A glass surface stays at opacity 1 and fades its layers (--mat-o).
  if (rec.glass) {
    s.style.opacity = '1';
    s.style.setProperty('--mat-o', f.opacity.toFixed(5));
  } else {
    s.style.opacity = f.opacity.toFixed(5);
    // The same value as a custom property: under Reduce Motion 00-base.css
    // pins opacity:1 !important on some summoned surfaces (.sa-dd-menu,
    // .activity-panel, .modal …), which beats this inline write, and
    // 25-shell-motion.css reads --mat-op back with a higher-specificity
    // !important so the §3.4 fade still shows (2026-09-25 fix round).
    s.style.setProperty('--mat-op', f.opacity.toFixed(5));
  }
  s.style.setProperty('--g-blur', `${f.blur.toFixed(3)}px`);
  s.style.setProperty('--g-refract', f.refract.toFixed(5));
  // The shadow is material: it never outlives the layers. The path's shadow
  // (coupled to u) is scaled by the layer opacity, so an opacity-led close —
  // or a Reduce Motion fade at rest geometry — does not leave an empty,
  // fully-shadowed frame behind while the contents are already gone (seen in
  // the fix-round render of the dropdown close at 60ms). onFrame reports the
  // written value as `shadowCss`; `shadow` stays the path's channel.
  const shadowCss = f.shadow * f.opacity;
  f.shadowCss = shadowCss;
  s.style.setProperty('--g-ctx-shadow', shadowCss.toFixed(5));
  s.style.setProperty('--g-recede', f.recede.toFixed(5));

  // The travelling subtree only; settle() runs the full pass once.
  try { glassRefreshTravel(s); } catch (_) { /* material optional; the travel is not */ }

  rec.u = u;
  rec.o = f.opacity;
  rec.last = f;
  rec.frames++;

  if (typeof rec.onFrame === 'function') {
    rec.onFrame({
      ...f,
      i: rec.frames - 1,
      dir: rec.dir,
      mode: rec.mode,
      transform: s.style.transform,
      transformOrigin: s.style.transformOrigin,
      // Sampled, not assumed: a travelling surface must stay clickable.
      pointerEvents: (computed(s) && computed(s).pointerEvents) || s.style.pointerEvents || '',
      disabled: !!(rec.trigger && (rec.trigger.disabled || rec.trigger.hasAttribute?.('disabled'))),
    });
  }
  return f;
}

/** The terminal state of a travel: inline overrides go back to the cascade. */
function settle(rec) {
  const s = rec.surface;
  rec.running = false;
  caf(rec.rafId);
  rec.rafId = null;
  release(s);
  if (rec.dir === 'in') {
    s.style.removeProperty('transform');
    s.style.removeProperty('opacity');
    s.style.removeProperty('transform-origin');
    s.style.removeProperty('--mat-op');
    rec.u = 1;
    rec.o = 1;
  } else {
    // Dismissed: collapsed and invisible; transform-origin is kept so a re-open
    // from the same trigger starts where this ended.
    s.style.transform = `scale(${SOURCE.scale})`;
    s.style.opacity = '0';
    s.style.setProperty('--mat-op', '0');
    rec.u = 0;
    rec.o = 0;
  }
  try { glassRefresh(); } catch (_) { /* material optional */ }
  try { setGlassExpanding(false); } catch (_) { /* engine optional */ }
  if (typeof rec.onDone === 'function') rec.onDone(rec.dir);
  if (rec.resolve) rec.resolve(rec.dir);
}

/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE DRIVER
   ═══════════════════════════════════════════════════════════════════════════ */

function travel(surface, sourceRect, opts, dir) {
  if (!hasDom() || !surface || !surface.style) return null;
  const o = opts || {};

  // An in-flight travel is continued from the u it was interrupted at.
  const prior = recordOf(surface);
  const parked = prior && (prior.running || prior.parked) ? interrupt(surface) : null;

  const target = dir === 'in' ? 1 : 0;
  const uPrior = parked ? parked.u
    : (prior && Number.isFinite(prior.u) ? prior.u : (dir === 'in' ? 0 : 1));
  // The visible opacity, so an interrupted fade never jumps either.
  const oPrior = parked && Number.isFinite(parked.opacity) ? parked.opacity
    : (prior && Number.isFinite(prior.o) ? prior.o : (dir === 'in' ? 0 : 1));

  // Resting values survive an interruption (they were read before any inline
  // override). A fresh travel re-reads them: settle returned the tokens to the
  // cascade, and the theme may have changed.
  const rest = (parked && prior && prior.rest) ? prior.rest : restOf(surface);

  // A continued travel keeps its anchor, so reversal ends at the same source.
  const anchor = (parked && prior && prior.anchor && o.keepAnchor !== false)
    ? prior.anchor : anchorFor(surface, sourceRect);

  // §3.4 — the motion plan decides HOW this travels.
  const mode = o.instant ? 'none' : motionKind();

  const rec = {
    surface,
    dir,
    mode,
    anchor,
    rest,
    trigger: o.trigger || (prior && prior.trigger) || null,
    damping: o.damping || DAMPING.CRITICAL,
    onFrame: o.onFrame,
    onDone: o.onDone,
    u: uPrior,
    o: oPrior,
    frames: 0,
    running: true,
    parked: false,
    rafId: null,
    resolve: null,
    // Glass surfaces fade their layers, not themselves (see applyFrame).
    glass: !!(surface.classList && surface.classList.contains('lg')),
  };
  if (rec.glass && surface.setAttribute) surface.setAttribute('data-mat-fade', '');
  // A permanent marker: this surface's travels are driven here, so any CSS
  // entrance keyframe written for it (the interim .sa-dd-menu rule in
  // 25-shell-motion.css) stands down — a keyframe would be a second clock
  // running against these frames, and animations beat inline styles.
  if (surface.setAttribute && !(surface.hasAttribute && surface.hasAttribute('data-mat'))) {
    surface.setAttribute('data-mat', '');
  }
  rec.done = typeof Promise === 'function'
    ? new Promise((res) => { rec.resolve = res; })
    : null;
  if (_rec) _rec.set(surface, rec);

  /* Focus contract: fires synchronously at travel start, before the first
     * frame — focus entry on the way in, opener restoration on the way out. */
  if (typeof o.onStart === 'function') { try { o.onStart(dir); } catch (_) { /* caller's */ } }

  try { setGlassExpanding(true); } catch (_) { /* engine optional */ }

  const oTarget = dir === 'in' ? 1 : 0;

  /* ── REDUCE MOTION: a fade that arrives at rest optics (§3.4). Geometry and
   *    material sit at rest (u = 1) for the whole fade; only opacity moves,
   *    over --dur-fast, from wherever it is now (Reduce Motion or the
   *    Reduced setting, which motionAllowed() maps to the same plan). */
  if (mode === 'fade') {
    const fadeFull = readDurMs(surface, '--dur-fast');
    const fadeDur = fadeFull * Math.abs(oTarget - oPrior);
    // Every frame, the last one included, is at rest geometry: a dismissal
    // simply fades out where it stands (settle then parks it collapsed and
    // invisible, exactly as a full close does).
    if (!(fadeDur > 0) || typeof requestAnimationFrame !== 'function') {
      applyFrame(rec, 1, 1, oTarget);
      settle(rec);
      return handleFor(rec, 0);
    }
    const t0f = now();
    applyFrame(rec, 1, 1, oPrior);
    const stepFade = () => {
      if (!rec.running) return;
      const p = clamp((now() - t0f) / fadeDur, 0, 1);
      if (p >= 1) { applyFrame(rec, 1, 1, oTarget); settle(rec); return; }
      applyFrame(rec, 1, 1, oPrior + (oTarget - oPrior) * p);
      rec.rafId = raf(stepFade);
    };
    rec.rafId = raf(stepFade);
    return handleFor(rec, fadeDur);
  }

  const uStart = uPrior;
  const distance = Math.abs(target - uStart);

  /* Instant and degenerate cases: exactly ONE state application, zero
     * intermediate frames. */
  const durToken = dir === 'in' ? openDurToken(o) : (o.durVar || '--dur-fast');
  const full = readDurMs(surface, durToken);
  // Proportional to the distance left: an interruption at 40% takes 40% of a
  // full travel's time (no velocity discontinuity).
  const dur = full * (distance || 0);

  if (mode === 'none' || !(dur > 0) || distance === 0
    || typeof requestAnimationFrame !== 'function') {
    applyFrame(rec, target, undefined, oTarget);
    settle(rec);
    return handleFor(rec, 0);
  }

  const t0 = now();
  const ease = easingFor(rec.damping, dir);
  // The layers' own clock: in over the first 40%, out over the first 60%.
  const share = dir === 'in' ? FADE_IN_SHARE : FADE_OUT_SHARE;
  const opacityAt = (p) => oPrior + (oTarget - oPrior) * clamp(p / share, 0, 1);

  // Frame 0 is applied synchronously at uStart: an interrupted travel's first
  // out-frame equals its last in-frame, and onStart's focus trap is in place
  // before the first frame completes.
  applyFrame(rec, uStart, undefined, oPrior);

  const step = () => {
    if (!rec.running) return;
    const p = clamp((now() - t0) / dur, 0, 1);
    const e = ease(p);
    // uStart → target along the SAME path, whichever way it runs.
    const u = uStart + (target - uStart) * e;
    if (p >= 1) { applyFrame(rec, target, undefined, oTarget); settle(rec); return; }
    applyFrame(rec, u, undefined, opacityAt(p));
    rec.rafId = raf(step);
  };
  rec.rafId = raf(step);
  return handleFor(rec, dur);
}

function handleFor(rec, dur) {
  return {
    surface: rec.surface,
    dir: rec.dir,
    durationMs: dur,
    damping: rec.damping,
    mode: rec.mode,
    anchor: rec.anchor,
    get u() { return rec.u; },
    get frames() { return rec.frames; },
    get running() { return !!rec.running; },
    done: rec.done,
    cancel: () => interrupt(rec.surface),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   7 · PUBLIC SURFACE
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * materializeIn(surface, sourceRect, opts) → handle
 *
 * sourceRect is ignored when the surface carries data-beak/--beak-pos.
 * opts: { damping, spring, trigger, durVar, instant, onStart, onFrame, onDone, keepAnchor }
 * spring: 'snappy' (default) | 'smooth' (the palette; also DAMPING.SETTLE) |
 * 'sheet' (sheets). durVar overrides the token outright.
 * `instant` takes the single-application path — for a dismissal whose anchor
 * has gone (a scroll moved it).
 */
export function materializeIn(surface, sourceRect, opts) {
  return travel(surface, sourceRect, opts, 'in');
}

/**
 * materializeOut(surface, sourceRect, opts) → handle
 * The same path reversed; mid-arrival it continues from the visible state.
 */
export function materializeOut(surface, sourceRect, opts) {
  return travel(surface, sourceRect, opts, 'out');
}

/**
 * materializeOpen(surface, trigger, opts) → handle
 * The menu/popover form of materializeIn (§3.2): grows from the TRIGGER's rect
 * on the snappy spring unless opts.spring says otherwise, and records the
 * trigger for focus and for the close.
 */
export function materializeOpen(surface, trigger, opts) {
  const rect = trigger && typeof trigger.getBoundingClientRect === 'function'
    ? trigger.getBoundingClientRect() : null;
  return materializeIn(surface, rect, { spring: 'snappy', trigger: trigger || null, ...(opts || {}) });
}

/**
 * materializeClose(surface, trigger, onGone, opts) → handle
 * The opacity-led 150ms close (§3.2), then `onGone()` once the surface has
 * fully left — the caller hides, unportals or unmounts it THERE, never before
 * (a menu that is display:none'd first can only cut). onGone is not called
 * when the close is interrupted by a re-open, so a menu reopened mid-close is
 * never torn down under the pointer. Instant and a missing DOM call it
 * synchronously.
 */
export function materializeClose(surface, trigger, onGone, opts) {
  const rect = trigger && typeof trigger.getBoundingClientRect === 'function'
    ? trigger.getBoundingClientRect() : null;
  const o = opts || {};
  const userDone = o.onDone;
  const h = materializeOut(surface, rect, {
    ...o,
    trigger: trigger || o.trigger || null,
    onDone: (dir) => {
      if (typeof userDone === 'function') userDone(dir);
      if (dir === 'out' && typeof onGone === 'function') onGone();
    },
  });
  if (!h && typeof onGone === 'function') onGone();
  return h;
}

/**
 * interrupt(surface) → the parked frame, or null.
 * Stops the driver and leaves the surface exactly where it is; the record
 * keeps u, anchor and resting values so the next travel continues from there.
 */
export function interrupt(surface) {
  const rec = recordOf(surface);
  if (!rec) return null;
  if (!rec.running && !rec.parked) return null;
  rec.running = false;
  rec.parked = true;
  caf(rec.rafId);
  rec.rafId = null;
  if (rec.resolve) { rec.resolve('interrupted'); rec.resolve = null; }
  return { u: rec.u, dir: rec.dir, ...(rec.last || {}) };
}

/* ═══════════════════════════════════════════════════════════════════════════
   8 · IMMEDIATE PRESS RESPONSE — press feedback starts on pointer-down or
   key-down (keyboard Enter has no :active phase), published as
   data-pressing and styled by 25-shell-motion.css through the --scale-press
   family. Delegated on `document` (survives #app re-renders); pointerdown is
   capture + passive — it never blocks a scroll.
   ═══════════════════════════════════════════════════════════════════════════ */

/* DESIGN-1.6 §3.2 (2026-09-25): the press bounce belongs to BUTTONS and GLASS
 * CAPSULE ITEMS only. Sidebar rows, segmented controls, tabs, menu rows,
 * cards, table rows and charts report contact through a fill change alone, so
 * they are never marked.
 *
 * FIX ROUND (2026-09-25): "any <button> or [role=button]" was too wide — the
 * app renders many rows and cards AS buttons (.mrl-row, .disc-row, .song-card,
 * .pd-k-card[role=button], .mus-crow, .prow …), and those bounced. The rule is
 * now an ALLOW-list, decided per element in pressKind():
 *   1. the nearest interactive element (CANDIDATE) is the one judged;
 *   2. it never presses inside structure (PRESS_EXCLUDED, an ancestor test);
 *   3. it never presses when it IS structure — any class token naming a row,
 *      card, tile, cell, segment or tab (STRUCTURE_TOKEN), or a structural
 *      role;
 *   4. it presses when it is a glass capsule item (inside a toolbar .cpill), a
 *      button-family control (a class token containing "btn": .btn, .iconbtn,
 *      .icon-btn, .srchbtn, .sn-btn …), one of the icon controls
 *      25-shell-motion.css gives the icon rung, or an unclassed <button>.
 * Everything else (chips, pills, links, rows, cards) keeps fill-only feedback. */
const CANDIDATE = 'button, [role="button"], summary, a.btn';
const PRESS_EXCLUDED = [
  '#sidebar', '#tabs', '.sb-body',
  '[role="tab"]', '[role="radio"]', '[role="option"]',
  '[role="menuitem"]', '[role="menuitemradio"]', '[role="menuitemcheckbox"]',
  '[role="row"]', '[role="gridcell"]', '[role="listbox"]', '[role="menu"]',
  '[role="tablist"]', '[role="radiogroup"]', 'tr', 'table',
  '.seg', '.segmented', '.seg-btn', '.mc-split-seg', '.xtabs', '.drawer-tab',
  '.menurow', '.sa-dd-menu', '.chart-legend-item', '.legend-toggle', 'svg',
].join(', ');
/* A class token that names structure. `row`/`card`/`tile`/`cell`/`seg`
 * anywhere in the token (mrl-row, mus-crow, acctrow, song-card, bdtile,
 * jr-seg-btn), or a token that ENDS WITH `tab`/`tabs` (tab, xseg-tab,
 * pal-ftab) — never a mere prefix like `table-`. */
const STRUCTURE_TOKEN = /row|card|tile|cell|seg|tabs?$/;
const STRUCTURE_ROLES = new Set(['tab', 'radio', 'option', 'row', 'gridcell',
  'menuitem', 'menuitemradio', 'menuitemcheckbox', 'switch', 'checkbox', 'link']);
/* The icon family 25-shell-motion.css gives --scale-press-icon, plus the two
 * glyph controls that carry no "btn" token. */
const ICON_CONTROLS = new Set([
  'ico', 'iconbtn', 'icon-btn', 'srchbtn', 'notif-bell-btn', 'inflight-stop',
  'gscope-chip-clear', 'cpt-chip-x', 'lens-close', 'cmp-saved-chip-del',
  'expl-saved-pin', 'expl-saved-x', 'expl-legend-x', 'lp-x', 'pc-dismiss',
  'roster-pin', 'roster-cmp-chip-x', 'tm-pair-x', 'tdy-pin', 'whyq', 'pact',
]);
const PRESS_KEYS = { Enter: 1, ' ': 1, Spacebar: 1 };

function classTokens(el) {
  let raw = '';
  try { raw = (el.getAttribute && el.getAttribute('class')) || ''; } catch (_) { raw = ''; }
  if (!raw && typeof el.className === 'string') raw = el.className;
  return String(raw).split(/\s+/).filter(Boolean);
}

/**
 * pressKind(el) → 'capsule' | 'button' | 'icon' | null — why an element
 * presses, or null when it keeps fill-only feedback. Exported for the tests
 * and for the appearance panel's readout.
 */
export function pressKind(el) {
  if (!el || typeof el.closest !== 'function') return null;
  const role = el.getAttribute ? el.getAttribute('role') : null;
  if (role && STRUCTURE_ROLES.has(role)) return null;
  const tokens = classTokens(el);
  if (tokens.some((t) => STRUCTURE_TOKEN.test(t))) return null;
  try {
    if (el.closest(PRESS_EXCLUDED)) return null;
  } catch (_) { /* an engine without one of these selectors: judge the rest */ }
  // Glass capsules are the toolbar's .cpill groups. (#wscap, the artist
  // switcher, lives inside #sidebar, which is excluded above: a sidebar item
  // gets fill-only feedback per §3.2 — w1ai-b 2026-09-25 removed the dead
  // `#wscap` branch the verifier found.)
  let capsule = null;
  try { capsule = el.closest('.cpill'); } catch (_) { capsule = null; }
  if (capsule && capsule !== el) return 'capsule';
  if (tokens.some((t) => ICON_CONTROLS.has(t))) return 'icon';
  if (tokens.some((t) => t.includes('btn'))) return 'button';
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'BUTTON' && tokens.length === 0) return 'button';
  return null;
}

let _pressBooted = false;
let _held = null;
let _releaseTimer = null;

function pressableFrom(target) {
  if (!target || typeof target.closest !== 'function') return null;
  const el = target.closest(CANDIDATE);
  if (!el) return null;
  if (el.disabled) return null;
  if (el.getAttribute && el.getAttribute('aria-disabled') === 'true') return null;
  // Only buttons and glass capsule items bounce (pressKind above); a row, a
  // card, a segment, a tab or anything inside structure keeps fill-only
  // feedback and is never marked.
  return pressKind(el) ? el : null;
}

/* The contact glow's centre (§3.2, glass capsules only): the pointer's
 * position inside the control, as percentages; a key press glows from the
 * centre. Written as two custom properties the CSS reads. */
function placeGlow(el, e) {
  if (!el || !el.style || typeof el.style.setProperty !== 'function') return;
  let x = 50;
  let y = 50;
  if (e && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)
    && typeof el.getBoundingClientRect === 'function') {
    const r = el.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0) {
      x = clamp(((e.clientX - r.left) / r.width) * 100, 0, 100);
      y = clamp(((e.clientY - r.top) / r.height) * 100, 0, 100);
    }
  }
  el.style.setProperty('--press-x', `${x.toFixed(1)}%`);
  el.style.setProperty('--press-y', `${y.toFixed(1)}%`);
}

function pressDown(el, e) {
  if (!el || !el.setAttribute) return;
  if (_held && _held !== el) pressUp();
  if (_releaseTimer != null) { clearTimeout(_releaseTimer); _releaseTimer = null; }
  _held = el;
  placeGlow(el, e);
  el.setAttribute('data-pressing', '1');
}

function pressUp() {
  const el = _held;
  _held = null;
  if (!el || !el.setAttribute) return;
  // '0' is the releasing state (it carries --dur-press-up); the attribute is
  // then removed rather than left at a falsy value.
  el.setAttribute('data-pressing', '0');
  const up = readDurMs(el, '--dur-slow');
  const drop = () => {
    _releaseTimer = null;
    if (el.getAttribute('data-pressing') === '0') {
      el.removeAttribute('data-pressing');
      if (el.style && typeof el.style.removeProperty === 'function') {
        el.style.removeProperty('--press-x');
        el.style.removeProperty('--press-y');
      }
    }
  };
  if (_releaseTimer != null) clearTimeout(_releaseTimer);
  if (up > 0 && typeof setTimeout === 'function') _releaseTimer = setTimeout(drop, up);
  else drop();
}

/**
 * initPressResponse() — idempotent; binds the delegated press pair once.
 */
export function initPressResponse() {
  if (!hasDom() || _pressBooted) return false;
  _pressBooted = true;

  document.addEventListener('pointerdown', (e) => {
    if (e && e.button != null && e.button !== 0) return;
    pressDown(pressableFrom(e && e.target), e);
  }, { capture: true, passive: true });

  document.addEventListener('keydown', (e) => {
    if (!e || !PRESS_KEYS[e.key]) return;
    if (e.repeat) return;
    pressDown(pressableFrom(e.target), null);
  }, { capture: true, passive: true });

  document.addEventListener('pointerup', pressUp, true);
  document.addEventListener('pointercancel', pressUp, true);
  document.addEventListener('keyup', (e) => { if (!e || PRESS_KEYS[e.key]) pressUp(); }, true);
  // A press that loses the WINDOW mid-hold must not stay compressed forever.
  // Fix round 2026-09-25: this listened for `blur` on document in the capture
  // phase, which also catches every ELEMENT blur — pressing a control moves
  // focus, the previously focused element blurs, and the press was released
  // on the same pointerdown (seen in the headless render: data-pressing="0"
  // while the pointer was still down). Only the window losing focus counts.
  if (typeof window !== 'undefined' && window && typeof window.addEventListener === 'function') {
    window.addEventListener('blur', (e) => { if (!e || e.target === window) pressUp(); });
  }
  return true;
}

/** Test teardown: forget the held control. Listeners stay bound (document-level). */
export function resetPressState() {
  if (_releaseTimer != null) { clearTimeout(_releaseTimer); _releaseTimer = null; }
  if (_held && _held.removeAttribute) _held.removeAttribute('data-pressing');
  _held = null;
}

/** Introspection for tests and for the appearance panel's motion readout. */
export function pressedElement() { return _held; }
