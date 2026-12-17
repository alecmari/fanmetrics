// components/backdrop.js — the substrate engine. CSS: styles/97-backdrop.css.
//
// Owns the #field DOM, the root attributes (data-backdrop, data-grain,
// data-static, data-bd-motion, data-hidden) and the four colour wells
// (--bd-h1..4 / --bd-c1..4 / --bd-ink-k). The full character picker always
// ships; the default posture is `field` + `animated`.
//
// Colour is persisted per backdrop PER THEME (a good dark Aurora is different
// numbers from a good light one). Follow-accent is the default and is exact by
// construction: well N = accent hue + the offset the stops were authored with.
//
// Never: bind the field to data (it may show THAT there is activity, never
// whether it was good — no read-model imports); expose a continuous
// intensity slider; write --floor-a or --glass-floor (the luminance veil and
// opacity floors are unreachable from the colour editor because they are not
// implemented here); animate a filter, blur or background-position (motion is
// CSS keyframes on transform/opacity; no per-frame loop here); hard-code one
// character.
//
// The backdrop motion state is data-static + data-bd-motion; `data-motion` is
// the motion-profile axis (00-skins.css) and not ours. The accent seed
// (--acc-h / --acc-c) is read off <html>; when absent the wells are left as
// the stylesheet resolved them, never guessed. initBackdrop() is the single
// entry point; no import-time side effects.
//
// DESIGN-1.6 §2.3 (2026-09-25 optimize-16 w1d): THE ANIMATED FIELD IS RETIRED.
// initBackdrop() no longer mounts #field (and removes one left by an older
// boot); the wells this module resolves now paint the static ambient
// substrate `#ambient` (components/ambient.js). The characters, the motion
// switch and the parallax entry points stay exported for one release so their
// callers and tests keep compiling; with no #field on the page they paint
// nothing. Unit 3.2 deletes them with the #field CSS.

import { glassRefresh, glassResolve } from './glass.js';
import { initAmbient, refreshAmbient } from './ambient.js';

/* ═══════════════════════════════════════════════════════════════════════════
   0 · ENVIRONMENT
   ═══════════════════════════════════════════════════════════════════════════ */

const hasDom = () => typeof document !== 'undefined' && !!document.documentElement;
const rootEl = () => (hasDom() ? document.documentElement : null);

function mq(query) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(query);
  } catch (_) {
    return null;
  }
}

function onMq(m, fn) {
  if (!m) return;
  if (typeof m.addEventListener === 'function') m.addEventListener('change', fn);
  else if (typeof m.addListener === 'function') m.addListener(fn);
}

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE FOUR CHARACTERS — `note` says what the setting IS, not a mood.
   ═══════════════════════════════════════════════════════════════════════════ */

export const BACKDROPS = [
  { id: 'paper', name: 'Paper', note: 'Calm. The quiet default.' },
  { id: 'field', name: 'Field', note: 'Accent-reactive drift.' },
  { id: 'aurora', name: 'Aurora', note: 'Banded colour, deepest.' },
  { id: 'ink', name: 'Ink', note: 'Deep and near-still.' },
];

export const backdropOf = (id) => BACKDROPS.find((b) => b.id === id) || BACKDROPS[0];
const isBackdropId = (id) => BACKDROPS.some((b) => b.id === id);

/* Default character `field`, default motion `animated` (owner rulings).
   Reduced motion still forces Still, and the Off detent persists per user. */
export const BACKDROP_DEFAULT = 'field';
export const MOTION_DEFAULT = 'animated';
export const GRAIN_DEFAULT = 1;

/* Motion is an On/Off choice; each character owns its own signature in
   97-backdrop.css §8b. `still` is the stored off value. The normalizer below
   maps the retired Gentle/Flowing choices onto `animated`. */
export const BACKDROP_MOTIONS = ['still', 'animated'];

/* The ONE label vocabulary, so the overlay sheet and the Settings mirror
   cannot drift apart. */
export const BACKDROP_MOTION_OPTIONS = [
  ['still', 'Off'],
  ['animated', 'On'],
];

export function normalizeBackdropMotion(id) {
  if (id === 'animated' || id === 'gentle' || id === 'flowing') return 'animated';
  return 'still';
}

export const backdropMotionLabel = (id) => {
  const hit = BACKDROP_MOTION_OPTIONS.find((o) => o[0] === normalizeBackdropMotion(id));
  return hit ? hit[1] : BACKDROP_MOTION_OPTIONS[0][1];
};

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE FOUR SUBSTRATE COLOUR WELLS
   The substrate is expressed over four wells, each a HUE and a CHROMA — never a
   lightness. L stays system-owned (light L 84.5-96.5, dark L 15-43), which
   keeps the amplitude discipline out of reach of any picker.
   ═══════════════════════════════════════════════════════════════════════════ */

/* per-theme offsets from the accent hue that the substrate stops are authored with */
export const BD_WELL_BASE = { light: [0, 34, -52, 112], dark: [0, 48, -62, 130] };
export const BD_C_CEIL = 0.175; /* the accent rail's own chroma ceiling */
export const BD_K_CEIL = 1.5; /* Ink strata-contrast ceiling            */

/* Each backdrop exposes only the wells it paints with, plus at most one
   scalar — a control that does nothing is worse than none. */
export const BD_EDITOR = {
  aurora: {
    wells: 4,
    labels: ['Curtain core', 'Upper drift', 'Lower drift', 'Far drift'],
    blurb:
      'Aurora paints with all four wells: the core is the money band under the chrome, the drifts are the strata and the curtains that walk down the page.',
  },
  field: {
    wells: 2,
    labels: ['Pool one', 'Pool two'],
    extra: {
      key: 'spread',
      name: 'Spread',
      min: 40,
      max: 160,
      def: 100,
      unit: '%',
      hint: 'How far the two derived wells fan out from your pair. Low is a monochrome field; high is a full spectrum.',
    },
    blurb:
      'Field paints from two pools; the lower strata are derived from them by Spread, so the field stays a family however far you push it.',
  },
  ink: {
    wells: 1,
    labels: ['Depth pool'],
    extra: {
      key: 'contrast',
      name: 'Strata contrast',
      min: 40,
      max: 200,
      def: 100,
      unit: '%',
      hint: 'Scales every strata alpha. Past 150% it is clamped — Ink is a deep field, not a striped one.',
    },
    blurb:
      'Ink is tonal by design: the strata are neutral and only the depth pool carries hue. Contrast is the control that matters here.',
  },
  paper: {
    wells: 1,
    labels: ['Warmth'],
    blurb:
      'Paper is calm on purpose — one warmth well, no strata, no curtains. If you want structure, that is what the other three characters are.',
  },
};

/* NAMED COLOURWAYS. Absolute hues + chroma, so the same numbers are legal in
   both themes: the theme owns L and the per-stop chroma multipliers, which is
   precisely why a colourway can be theme-agnostic without being theme-blind. */
export const BD_COLORWAYS = {
  aurora: [
    { id: 'borealis', name: 'Borealis', note: 'green → indigo', wells: [{ h: 168, c: 0.15 }, { h: 205, c: 0.132 }, { h: 132, c: 0.12 }, { h: 262, c: 0.1 }] },
    { id: 'sodium', name: 'Sodium Dusk', note: 'amber → rust', wells: [{ h: 38, c: 0.15 }, { h: 62, c: 0.138 }, { h: 12, c: 0.126 }, { h: 96, c: 0.09 }] },
    { id: 'current', name: 'Deep Current', note: 'blue → violet', wells: [{ h: 244, c: 0.14 }, { h: 276, c: 0.15 }, { h: 208, c: 0.12 }, { h: 318, c: 0.1 }] },
    { id: 'rosewood', name: 'Rosewood', note: 'red → magenta', wells: [{ h: 8, c: 0.14 }, { h: 344, c: 0.13 }, { h: 44, c: 0.118 }, { h: 300, c: 0.09 }] },
    { id: 'slate', name: 'Slate', note: 'near-monochrome', wells: [{ h: 255, c: 0.038 }, { h: 232, c: 0.03 }, { h: 278, c: 0.028 }, { h: 210, c: 0.022 }] },
  ],
  field: [
    { id: 'meadow', name: 'Meadow', note: 'green', wells: [{ h: 148, c: 0.13 }, { h: 108, c: 0.12 }], extra: 100 },
    { id: 'tide', name: 'Tide', note: 'blue', wells: [{ h: 212, c: 0.13 }, { h: 178, c: 0.112 }], extra: 115 },
    { id: 'clay', name: 'Clay', note: 'terracotta', wells: [{ h: 46, c: 0.14 }, { h: 22, c: 0.122 }], extra: 85 },
    { id: 'orchid', name: 'Orchid', note: 'magenta', wells: [{ h: 318, c: 0.14 }, { h: 286, c: 0.13 }], extra: 100 },
    { id: 'ash', name: 'Ash', note: 'quiet', wells: [{ h: 258, c: 0.04 }, { h: 220, c: 0.032 }], extra: 70 },
  ],
  ink: [
    { id: 'graphite', name: 'Graphite', note: 'neutral', wells: [{ h: 285, c: 0.03 }], extra: 90 },
    { id: 'midnight', name: 'Midnight', note: 'blue-black', wells: [{ h: 262, c: 0.09 }], extra: 118 },
    { id: 'umber', name: 'Umber', note: 'warm', wells: [{ h: 58, c: 0.07 }], extra: 100 },
    { id: 'verdigris', name: 'Verdigris', note: 'green-black', wells: [{ h: 176, c: 0.08 }], extra: 110 },
  ],
  paper: [
    { id: 'linen', name: 'Linen', note: 'warm white', wells: [{ h: 84, c: 0.022 }] },
    { id: 'bone', name: 'Bone', note: 'neutral', wells: [{ h: 66, c: 0.016 }] },
    { id: 'mist', name: 'Mist', note: 'cool', wells: [{ h: 232, c: 0.02 }] },
    { id: 'blush', name: 'Blush', note: 'pink', wells: [{ h: 18, c: 0.022 }] },
  ],
};

/* the curated hue row under every well — one click away from a good answer */
export const BD_HUE_PRESETS = [12, 44, 88, 142, 178, 206, 248, 288, 322];

export function bdSpec(id) {
  return BD_EDITOR[id] || BD_EDITOR.paper;
}

/* ═══════════════════════════════════════════════════════════════════════════
   3 · MODULE STATE
   Persistence belongs to the Appearance panel, which seeds `backdrop`,
   `motion`, `grain` and `bdcolors` through initBackdrop; this module
   reports changes through onPersist and never touches localStorage.
   ═══════════════════════════════════════════════════════════════════════════ */

let backdrop = BACKDROP_DEFAULT;
let motion = MOTION_DEFAULT;
let grain = GRAIN_DEFAULT;
let bdcolors = {};
let clampNote = '';
let booted = false;
let mqMotion = null;
let accentProvider = null;
let onPersist = null;

export const getBackdrop = () => backdrop;
export const getBackdropMotion = () => motion;
export const getGrain = () => grain;
export const getBdColors = () => bdcolors;
export const getClampNote = () => clampNote;

/* The resolved motion state: the owner's choice, with reduced motion winning.
 *
 * Independent of the motion PROFILE by design: data-motion="instant" governs
 * interaction speed, backdrop drift is ambience on its own axis. Only
 * prefers-reduced-motion stills both (tests/wave6-exit-gate.test.js pins
 * that Instant does not force Still). */
export function isStill() {
  return motion === 'still' || !!(mqMotion && mqMotion.matches);
}

function isDarkMode() {
  const root = rootEl();
  return !!root && root.getAttribute('data-mode') === 'dark';
}

/* ═══════════════════════════════════════════════════════════════════════════
   4 · THE FIELD MARKUP — eight inset:0 layers in paint order. aria-hidden:
   the substrate is ambience with nothing to say to a reader.
   ═══════════════════════════════════════════════════════════════════════════ */

const FIELD_ID = 'field';

/* [class, childCount] in the contract's exact source order */
const FIELD_LAYERS = [
  ['blobs', 'blob', 4],
  ['caustics', 'caustic', 2],
  ['mesh mesh-static', null, 0],
  ['bands', null, 0],
  ['curtains', 'curtain', 3],
  ['grade', null, 0],
  ['floor', null, 0],
  ['vignette', null, 0],
  ['grain', null, 0],
];

export function mountField() {
  if (!hasDom() || !document.body) return null;
  const existing = document.getElementById(FIELD_ID);
  if (existing) return existing;

  const field = document.createElement('div');
  field.id = FIELD_ID;
  field.setAttribute('aria-hidden', 'true');

  for (const [cls, childCls, count] of FIELD_LAYERS) {
    const layer = document.createElement('div');
    layer.className = 'layer ' + cls;
    for (let i = 0; i < count; i++) {
      const child = document.createElement('div');
      child.className = childCls;
      layer.appendChild(child);
    }
    field.appendChild(layer);
  }

  /* first child of <body>: the field is z-index 0 and everything else paints
     over it, so it wants to be first in both the DOM and the stacking order. */
  document.body.insertBefore(field, document.body.firstChild);
  return field;
}

export function unmountField() {
  if (!hasDom()) return;
  const field = document.getElementById(FIELD_ID);
  if (field && field.parentNode) field.parentNode.removeChild(field);
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · THE ACCENT SEED — --acc-h / --acc-c, written on <html> by the accent
   engine, read here off the root. Absent → null, and the wells keep what the
   stylesheet resolved. Nothing is guessed.
   ═══════════════════════════════════════════════════════════════════════════ */

function readVar(name) {
  const root = rootEl();
  if (!root || typeof getComputedStyle !== 'function') return NaN;
  const raw = getComputedStyle(root).getPropertyValue(name);
  if (!raw) return NaN;
  return parseFloat(String(raw).trim());
}

function accentSeed() {
  if (typeof accentProvider === 'function') {
    const seed = accentProvider();
    if (seed && Number.isFinite(seed.h) && Number.isFinite(seed.c)) return { h: seed.h, c: seed.c };
  }
  const h = readVar('--acc-h');
  const c = readVar('--acc-c');
  if (!Number.isFinite(h) || !Number.isFinite(c)) return null;
  return { h, c };
}

/* the live value of a well (what is on screen), for when the editor opens
   before an accent seed exists. */
function liveWell(i) {
  const h = readVar('--bd-h' + (i + 1));
  const c = readVar('--bd-c' + (i + 1));
  return {
    h: Number.isFinite(h) ? h : 0,
    c: Number.isFinite(c) ? c : 0,
  };
}

export function bdAccentWell(i) {
  const seed = accentSeed();
  if (!seed) return liveWell(i);
  const base = BD_WELL_BASE[isDarkMode() ? 'dark' : 'light'];
  return { h: Math.round((seed.h + base[i] + 720) % 360), c: seed.c };
}

/* ═══════════════════════════════════════════════════════════════════════════
   6 · THE SAVED PALETTES · per backdrop PER THEME
     bdcolors["aurora:dark"] = { mode, cw, wells:[{h,c}...], extra }
   `mode` is 'accent' (default) or 'custom'. `cw` is the picked colourway id,
   used only to highlight its chip, never to derive colour.
   ═══════════════════════════════════════════════════════════════════════════ */

export function bdKey(id) {
  return (id || backdrop) + ':' + (isDarkMode() ? 'dark' : 'light');
}

export function bdConf(id) {
  return bdcolors[bdKey(id)] || null;
}

/* the working copy the editor mutates: follow-accent seeds it from the accent
   so the first drag starts from where the eye already is, never from black. */
export function bdWorking() {
  const conf = bdConf();
  const spec = bdSpec(backdrop);
  if (conf && conf.mode === 'custom') {
    const w = (conf.wells || []).slice(0, spec.wells);
    while (w.length < spec.wells) w.push(bdAccentWell(w.length));
    return {
      mode: 'custom',
      cw: conf.cw || null,
      wells: w,
      extra: typeof conf.extra === 'number' ? conf.extra : spec.extra ? spec.extra.def : 100,
    };
  }
  const w = [];
  for (let i = 0; i < spec.wells; i++) w.push(bdAccentWell(i));
  return { mode: 'accent', cw: null, wells: w, extra: spec.extra ? spec.extra.def : 100 };
}

/* write (or clear, with a null conf) the palette for the ACTIVE backdrop and
   the ACTIVE theme, then repaint. */
export function setBackdropColors(conf) {
  const k = bdKey();
  const next = { ...bdcolors };
  if (conf) next[k] = conf;
  else delete next[k];
  bdcolors = next;
  if (typeof onPersist === 'function') onPersist('bdcolors', bdcolors);
  applySubstrateColor();
  return bdcolors;
}

/* "Reset to follow accent" for the active backdrop + theme. */
export const resetBackdropColors = () => setBackdropColors(null);

/* ═══════════════════════════════════════════════════════════════════════════
   7 · THE RESOLVER · wells → --bd-h1..4 / --bd-c1..4 / --bd-ink-k
   Guardrails match the accent solver: chroma is clamped to the accent ceiling
   (0.175) and the clamp is disclosed; the slider travels past the ceiling so
   the clamp is reachable. Ink's strata contrast is clamped to 1.50. The floor
   veil and opacity floors are not reachable from here at all.
   ═══════════════════════════════════════════════════════════════════════════ */

export function applySubstrateColor() {
  const root = rootEl();
  if (!root) return null;

  const dark = isDarkMode();
  const base = BD_WELL_BASE[dark ? 'dark' : 'light'];
  const spec = bdSpec(backdrop);
  const conf = bdConf();
  const notes = [];
  let hs;
  let cs;
  let k = 1;

  if (!conf || conf.mode !== 'custom') {
    /* FOLLOW ACCENT — identical to the stylesheet's authored substrate. */
    const seed = accentSeed();
    if (!seed) {
      /* No accent seed available: leave the wells as the stylesheet resolved
               them; nothing is invented. */
      clampNote = '';
      return null;
    }
    hs = base.map((o) => (seed.h + o + 720) % 360);
    cs = [seed.c, seed.c, seed.c, seed.c];
  } else {
    const w = conf.wells || [];
    const get = (i) => w[i] || bdAccentWell(i);
    const cl = (v) => {
      let c = Math.max(0, Number(v) || 0);
      if (c > BD_C_CEIL) {
        c = BD_C_CEIL;
        notes.push('chroma');
      }
      return c;
    };
    const w1 = get(0);
    if (spec.wells >= 4) {
      hs = [get(0).h, get(1).h, get(2).h, get(3).h];
      cs = [cl(get(0).c), cl(get(1).c), cl(get(2).c), cl(get(3).c)];
    } else if (spec.wells === 2) {
      /* FIELD · two authored pools, two DERIVED by Spread. Deriving rather than
         exposing keeps a two-slider control from producing a four-hue mess. */
      const sp = Math.max(0.4, Math.min(1.6, (Number(conf.extra) || 100) / 100));
      const a = get(0);
      const b = get(1);
      hs = [a.h, b.h, (a.h - 52 * sp + 720) % 360, (b.h + 78 * sp + 720) % 360];
      cs = [cl(a.c), cl(b.c), cl(a.c * 0.9), cl(b.c * 0.62)];
    } else {
      /* INK / PAPER · one well; the rest follow it on the theme's own fan, so
         the mesh and the blobs stay a family with the pool. */
      hs = base.map((o) => (w1.h + o + 720) % 360);
      const c1 = cl(w1.c);
      cs = [c1, c1, c1, c1];
    }
    if (spec.extra && spec.extra.key === 'contrast') {
      k = Math.max(0.4, (Number(conf.extra) || 100) / 100);
      if (k > BD_K_CEIL) {
        k = BD_K_CEIL;
        notes.push('contrast');
      }
    }
  }

  const S = root.style;
  for (let i = 0; i < 4; i++) {
    S.setProperty('--bd-h' + (i + 1), hs[i].toFixed(1));
    S.setProperty('--bd-c' + (i + 1), cs[i].toFixed(4));
  }
  S.setProperty('--bd-ink-k', k.toFixed(3));

  const hitChroma = notes.indexOf('chroma') >= 0;
  const hitContrast = notes.indexOf('contrast') >= 0;
  clampNote =
    hitChroma && hitContrast
      ? 'Clamped: chroma held at ' + BD_C_CEIL + ' and strata contrast at ' + Math.round(BD_K_CEIL * 100) + '%.'
      : hitChroma
        ? 'Clamped: chroma held at ' + BD_C_CEIL + ', the same ceiling the accent rail runs.'
        : hitContrast
          ? 'Clamped: strata contrast held at ' + Math.round(BD_K_CEIL * 100) + '%.'
          : '';

  /* The wells just moved, so glass.js's edge colour and data-substrate (derived
       from them) are stale until its resolver re-runs. glassResolve() is a no-op
       before initGlass, which keeps boot order unchanged. Never let the substrate
       fail because the material did — the field is always on screen. */
  try {
    glassResolve();
  } catch (_) {
    /* intentionally swallowed — see above */
  }
  /* …and the ambient substrate paints these wells (org wells, §2.3). */
  try {
    refreshAmbient();
  } catch (_) {
    /* the ambient must never break the wells either */
  }

  return { hs, cs, k, clampNote };
}

/* ═══════════════════════════════════════════════════════════════════════════
   8 · APPLY · the root attributes
   ═══════════════════════════════════════════════════════════════════════════ */

export function applyBackdrop() {
  const root = rootEl();
  if (!root) return null;

  root.setAttribute('data-backdrop', backdrop);
  /* a different character reads a different saved palette, so the wells are
     re-derived on every character change, not only on every accent change. */
  applySubstrateColor();
  root.setAttribute('data-grain', String(grain));

  /* One motion switch. Reduced motion forces Still — a designed static
       composition, not a paused frame. Parallax is motion too, so it is off in
       Still. */
  const still = isStill();
  root.setAttribute('data-static', still ? '1' : '0');

  /* The single writer of data-bd-motion. It carries the RESOLVED detent, so
       reduced motion can never pair data-static="1" with a moving
       data-bd-motion; 97-backdrop.css §8b gates every keyframe on it. */
  root.setAttribute('data-bd-motion', still ? 'still' : motion);
  /* Re-run parallax at the last known scroll position (Still resolves to 0
       inside applyFieldParallax), so leaving Still does not mis-register the
       field until the next scroll. */
  applyFieldParallax(lastScrollY);

  return { backdrop, motion, grain, still };
}

export function setBackdrop(id) {
  if (!isBackdropId(id)) return backdrop;
  backdrop = id;
  if (typeof onPersist === 'function') onPersist('backdrop', backdrop);
  applyBackdrop();
  return backdrop;
}

export function setBackdropMotion(next) {
  if (BACKDROP_MOTIONS.indexOf(next) < 0) return motion;
  motion = next;
  if (typeof onPersist === 'function') onPersist('motion', motion);
  applyBackdrop();
  return motion;
}

export function setGrain(next) {
  grain = next ? 1 : 0;
  if (typeof onPersist === 'function') onPersist('grain', grain);
  applyBackdrop();
  return grain;
}

/* ═══════════════════════════════════════════════════════════════════════════
   9 · PARALLAX
   Refraction is only legible when the backdrop moves relative to the lens.
   The cap and the field's -56 / -300 slack are one number pair: the box can
   never translate past its painted extent. No scroll listener here —
   layout/scroll-engine.js calls applyFieldParallax from its own rAF loop.
   ═══════════════════════════════════════════════════════════════════════════ */

export const PARALLAX = 0.15;
export const PARALLAX_CAP = 240;

let fieldY = -1;
let lastScrollY = 0;

export function applyFieldParallax(scrollY) {
  if (!hasDom()) return;
  lastScrollY = Number.isFinite(scrollY) ? Math.max(0, scrollY) : 0;
  const y = isStill() ? 0 : Math.min(PARALLAX_CAP, lastScrollY * PARALLAX);
  if (Math.abs(y - fieldY) < 0.5) return;
  fieldY = y;
  const f = document.getElementById(FIELD_ID);
  if (f) f.style.transform = 'translate3d(0,' + (-y).toFixed(1) + 'px,0)';
}

/* ═══════════════════════════════════════════════════════════════════════════
   10 · THE PAGE-VISIBILITY GATE (data-hidden, read by 97-backdrop.css)
   Needed because Electron's backgroundThrottling is disabled app-wide, so a
   hidden window would keep compositing. It PAUSES in place and resumes where
   it was — distinct from reduced motion, which composes Still.
   ═══════════════════════════════════════════════════════════════════════════ */

export function applyVisibility() {
  const root = rootEl();
  if (!root) return null;
  const hidden = typeof document !== 'undefined' && document.visibilityState !== 'visible';
  root.setAttribute('data-hidden', hidden ? '1' : '0');
  return hidden;
}

/* ═══════════════════════════════════════════════════════════════════════════
   11 · BOOT
   ═══════════════════════════════════════════════════════════════════════════ */

export function initBackdrop(opts) {
  const o = opts || {};
  if (!hasDom()) return { backdrop, motion, grain, still: isStill() };

  if (isBackdropId(o.backdrop)) backdrop = o.backdrop;
  if (typeof o.motion !== 'undefined') motion = normalizeBackdropMotion(o.motion);
  if (typeof o.grain !== 'undefined') grain = o.grain ? 1 : 0;
  if (o.bdcolors && typeof o.bdcolors === 'object') bdcolors = { ...o.bdcolors };
  if (typeof o.accentSeed === 'function') accentProvider = o.accentSeed;
  if (typeof o.onPersist === 'function') onPersist = o.onPersist;

  /* §2.3: the animated field is retired — never mounted, and one left by an
     earlier boot of this document is removed. #ambient replaces it. */
  unmountField();
  try {
    initAmbient();
  } catch (_) {
    /* the substrate must never fail because the ambient did */
  }

  if (!booted) {
    booted = true;
    mqMotion = mq('(prefers-reduced-motion: reduce)');
    onMq(mqMotion, () => applyBackdrop());
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', applyVisibility);
      /* The ONE theme event (theme.js). The wells are stored per theme and
         their offsets fork on light/dark, so a mode flip — including a macOS
         appearance flip under System — must re-resolve them, which also
         repaints the ambient and re-resolves the glass edge colour. */
      document.addEventListener('sa:theme-changed', () => {
        try {
          applySubstrateColor();
        } catch (_) {
          /* the theme must never fail because the substrate did */
        }
      });
    }
  }

  applyVisibility();
  const applied = applyBackdrop();

  /* The backdrop changed under every lens: re-settle the live scale and area
       meter (maps are unaffected). The substrate must never fail because the
       material did. */
  try {
    glassRefresh();
  } catch (_) {
    /* intentionally swallowed — see above */
  }

  return applied;
}
