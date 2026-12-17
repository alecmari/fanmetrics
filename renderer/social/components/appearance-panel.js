/* ═══════════════════════════════════════════════════════════════════════════
   THE APPEARANCE PANEL — the one control surface  ·  PORT U-07
   ═══════════════════════════════════════════════════════════════════════════

   CONTRACT
     ELEVATED-APP.html:6654-6903 (JS 9 · appearance panel, `renderAppearance`
     + the deep colour editor), :1197-1206 (legibility tier 1 — the sheet's
     plate is lifted +.20 over the theme floor, "barely-transparent smoke"),
     :1220-1420 (the panel's own CSS, ported to styles/11-appearance.css).
     Register W6 "Appearance details" + OD-AA / OD-W / OD-M / OD-V.
     Owner rulings RUL-14 as amended 2026-08-24 (backdrop default = field + animated) and
     RUL-15 / O13 (glass slider default 0.70 "Standard").

   WHAT THIS MODULE IS
     Every appearance preference in the product, in one place, wired to the
     three W0 engines that already own the arithmetic:
       · components/glass.js       (U-04) — the material
       · components/backdrop.js    (U-05) — the substrate
       · components/accent-engine.js (U-06) — the accent family
     plus theme.js (mode + accent seed) and profile.js (density + motion
     profile), both of which are frozen tonight and are COMPOSED WITH, never
     edited. This module owns the STORE and the CONTROL SURFACE. It owns no
     colour maths of its own: every number it renders is read back out of an
     engine, which is what stops the panel and the app from drifting apart.

   THE ONE THING IT DELIBERATELY DOES NOT HAVE — an anchor.
     The contract opens this sheet from `#apbtn` in the floating chrome and
     anchors it as `#appearance`, a SIBLING of the `.cx-r` capsule group.
     Ruling FR-2 re-sequenced U-03 (shell) to W4, so neither element exists
     tonight and the live shell is still the flow topbar. RECORDED DEVIATION
     D-U07-1: the panel ships DARK until W4. It is therefore built as a
     self-contained component — an exported render, an exported mount/open
     API, and its own delegated listeners — so it is fully exercisable by
     direct module inspection now and needs exactly one call site later.

   A23 — NO PREVIEW CANVAS. The app IS the preview; every control writes the
   live document. The single exception is `.lg--specimen`, U-04's one nested-
   glass carve-out, which paints its own opaque swatch beneath itself.

   TWO-PHASE CONTINUOUS CONTROLS. Every slider previews on `input` (no
   persist, no re-render — a re-render would destroy the slider under the
   pointer) and commits on `change`. The persist suppression is implemented
   in this module's own onPersist sink, not by reaching into an engine.
   ═══════════════════════════════════════════════════════════════════════════ */

import { escapeHtml } from '../lib.js';
import { livelinessControl } from './kit/liveliness.js';
import {
  loadTheme, saveTheme, applyTheme, THEME_CHOICES, THEME_CHOICE_IDS, themeChoiceOf, themeFromChoice,
} from '../theme.js';
import { loadProfile, saveProfile, applyProfile } from '../profile.js';
import {
  applyAppearanceVars,
  CHART_PALETTE_DEFS,
  chartPaletteOf,
} from '../screens/settings/appearance-vars.js';
import {
  ACCENT_DEFAULT,
  CHROMA_SLIDER_MAX,
  RAIL_OTHER,
  RAIL_PURPLE,
  applyAccent,
  getClampNote as accentClampNote,
  getReserveNote as accentReserveNote,
  ok,
  seedOf,
} from './accent-engine.js';
import {
  GLASS_DEFAULT,
  GLASS_STANDARD,
  areaBudget,
  chromeTintOf,
  getGlassLevel,
  glassLabel,
  glassScan,
  glassSettle,
  initGlass,
  setGlassA11y,
  setGlassLevel,
} from './glass.js';
import {
  BACKDROPS,
  BACKDROP_DEFAULT,
  BACKDROP_MOTIONS,
  BD_COLORWAYS,
  BD_C_CEIL,
  BD_HUE_PRESETS,
  GRAIN_DEFAULT,
  MOTION_DEFAULT,
  backdropOf,
  bdAccentWell,
  bdConf,
  applySubstrateColor,
  bdSpec,
  bdWorking,
  getBackdrop,
  getBackdropMotion,
  getBdColors,
  getClampNote as backdropClampNote,
  getGrain,
  initBackdrop,
  isStill,
  normalizeBackdropMotion,
  resetBackdropColors,
  setBackdrop,
  setBackdropColors,
  setBackdropMotion,
  setGrain,
} from './backdrop.js';
import {
  DEFAULT_CUSTOM,
  DISPLAYS_KEY,
  PRESETS,
  fieldsForDisplay,
  loadCustom,
  loadDisplayMemory,
  memoryFields,
  presetAppearancePatch,
  presetOf,
  rememberDisplay,
} from './appearance-model.js';

/* ═══════════════════════════════════════════════════════════════════════════
   1 · THE STORE — device-local, never synced (register W6 §3)

   Three stores are in play and they are deliberately NOT merged:
     · `sa_theme`      theme.js  — mode + accent seed / custom hue+chroma
     · `sa_profile`    profile.js — density + motion profile
     · `sa_appearance` HERE      — glass · backdrop · motion · grain · bdcolors
                                   · contrast · surfaces
   The first two already exist and already have loaders that tolerate unknown
   keys; folding them into a fourth store would orphan every value the owner
   has already set. This module's own keys are the four U-04/U-05 handed off
   ("persistence is NOT this module's job" — glass.js:150, backdrop.js:225)
   plus the two OD-AA controls.
   ═══════════════════════════════════════════════════════════════════════════ */

export const APPEARANCE_KEY = 'sa_appearance';

export const CONTRAST_MODES = ['system', 'more'];
export const SURFACE_MODES = ['glass', 'solid'];
/* optimize-16 (owner decision 2026-09-24): FOUR peer choices — Daylight ·
   Dusk · Midnight · System. The ids are theme.js's THEME_CHOICES; Midnight is
   stored as a dark with `darkTone: 'midnight'`, never as a new `mode`. */
export const THEME_MODES = THEME_CHOICE_IDS;
export const DENSITIES = ['comfortable', 'compact'];
export const MOTION_PROFILES = ['calm', 'standard', 'flowing', 'instant', 'reduced'];
/* 2026-09-24 optimize-16 (item 63): chart palette, a stored-but-unreachable
   profile field, promoted back to a real control. Ids come from
   appearance-vars.js, the single fallback authority that also APPLIES it.
   (The dark-mode variant it sat beside became the Midnight theme mode.) */
export const CHART_PALETTES = CHART_PALETTE_DEFS.map((d) => d.id);

/* The material cap macOS "Increase Contrast" applies, mirrored for the in-app
   control. SOURCE PIN: glass.js:191 `if (mqContrast.matches) g = Math.min(g,
   0.35)`. glass.js does not export it and glass.js is U-04's file, frozen —
   so the number is duplicated here with its pin rather than silently forked.
   If that line ever moves, this constant is the other half of the change. */
export const CONTRAST_CAP = 0.35;

/* THE MOTION-RULING MARKER. Every appearance write persists the FULL object,
   so every pre-flip store carries motion:'still' whether or not the owner ever
   touched that control — the frozen default is indistinguishable from a
   choice. The marker versions the ruling: a store WITHOUT it predates the
   2026-08-24 flip and its motion value is superseded by the ruled default; a
   store WITH it recorded a post-flip choice and is always respected. Bump the
   number if the default is ever re-ruled. */
export const BD_MOTION_RULING = 2;

export const DEFAULT_APPEARANCE = {
  glass: GLASS_DEFAULT, /* 0.70 — the Standard detent, RUL-15 / O13 */
  backdrop: BACKDROP_DEFAULT, /* 'field' — RUL-14                   */
  motion: MOTION_DEFAULT, /* 'animated' — On by owner ruling 2026-08-24 */
  bdMotionRuling: BD_MOTION_RULING,
  grain: GRAIN_DEFAULT, /* 1 — grain is not optional, only togglable */
  bdcolors: {},
  contrast: 'system',
  surfaces: 'glass',
  /* 1.6 B4 — the Customizer's own fields (components/appearance-model.js owns
     the ladders and the clamps; DEFAULT_CUSTOM is the token default = no-op). */
  ...DEFAULT_CUSTOM,
};

function clamp01(v, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/* Every read is tolerant and every write is guarded, the same posture every
   other `sa_*` key in this renderer takes. A corrupt store degrades to the
   ruled defaults; it never throws into a boot path. */
export function loadAppearance() {
  let parsed = null;
  try {
    parsed = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || 'null');
  } catch (_error) {
    parsed = null;
  }
  const raw = parsed && typeof parsed === 'object' ? parsed : {};
  return {
    glass: clamp01(raw.glass, DEFAULT_APPEARANCE.glass),
    backdrop: BACKDROPS.some((b) => b.id === raw.backdrop) ? raw.backdrop : DEFAULT_APPEARANCE.backdrop,
    /* The old Gentle / Flowing detents both meant the owner had opted in.
       Collapse either to the new boolean-shaped `animated` value at the read
       boundary so existing preferences survive the simpler control.
       PRE-RULING STORES (no marker, see BD_MOTION_RULING above): the ruled
       default supersedes the stored value — a frozen pre-flip 'still' was the
       old default written back by full-object persistence, not a choice. Note
       every pre-ruling value maps to 'animated' either way (gentle/flowing/
       animated by opt-in, still/absent by the flip). */
    motion: raw.bdMotionRuling >= BD_MOTION_RULING
      ? normalizeBackdropMotion(raw.motion)
      : DEFAULT_APPEARANCE.motion,
    bdMotionRuling: BD_MOTION_RULING,
    grain: typeof raw.grain === 'undefined' ? DEFAULT_APPEARANCE.grain : (raw.grain ? 1 : 0),
    bdcolors: raw.bdcolors && typeof raw.bdcolors === 'object' ? raw.bdcolors : {},
    contrast: CONTRAST_MODES.indexOf(raw.contrast) >= 0 ? raw.contrast : DEFAULT_APPEARANCE.contrast,
    surfaces: SURFACE_MODES.indexOf(raw.surfaces) >= 0 ? raw.surfaces : DEFAULT_APPEARANCE.surfaces,
    ...loadCustom(raw),
  };
}

let store = null;

export function getAppearance() {
  if (!store) store = loadAppearance();
  return store;
}

/* Immutable-style: the store is replaced, never mutated in place. */
export function saveAppearance(patch) {
  store = { ...getAppearance(), ...(patch || {}) };
  if (!pendingFlushSuppressed) writeAppearance();
  return store;
}

let pendingFlushSuppressed = false;

function writeAppearance() {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(getAppearance()));
  } catch (_error) {
    /* a full or disabled store must never break a control */
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   2 · THE EFFECTIVE MATERIAL LEVEL

   The slider's POSITION and the material's APPLIED level are two different
   numbers, and keeping them apart is what makes both Surfaces and Contrast
   honest: the owner's slider value is never destroyed by a switch that only
   means to cap it.

     Surfaces: Solid  → 0        → applyGlass writes data-glass="off"
     Contrast: More   → min(x, .35)  — the same cap the OS switch applies
     otherwise        → the stored value

   OD-W: this is the OS-INDEPENDENT reduced-transparency toggle. The OS switch
   is still live and still wins on its own — glass.js keeps both media
   listeners registered and re-resolves on every change — so the two compose
   rather than fight: either one alone is enough to reach matte.
   ═══════════════════════════════════════════════════════════════════════════ */

export function effectiveGlassLevel(state) {
  const s = state || getAppearance();
  if (s.surfaces === 'solid') return 0;
  if (s.contrast === 'more') return Math.min(s.glass, CONTRAST_CAP);
  return s.glass;
}

/* ═══════════════════════════════════════════════════════════════════════════
   3 · THE ACCENT BRIDGE

   theme.js owns the persisted seed (`sa_theme`); accent-engine.js owns the
   derivation. This panel is the control between them. `currentAccentSeed()`
   is also what the backdrop reads through initBackdrop's accentSeed provider,
   which is how "follow accent" wells stay on the live accent without
   backdrop.js having to know about theme.js.
   ═══════════════════════════════════════════════════════════════════════════ */

/* LIVE-DRAG PREVIEW SEED (owner bug 2026-08-24: "the chroma slider does not
   change as you drag it, it just changes when you let go"). The input branch
   previewed the accent tokens live, but this provider — which is what the
   backdrop's follow-accent wells read — kept returning the PERSISTED theme,
   so the substrate could not follow until the release commit saved it. During
   a drag the preview seed wins; every commit path clears it. */
let accentPreviewSeed = null;

export function setAccentPreviewSeed(seed) {
  accentPreviewSeed = seed && Number.isFinite(seed.h) && Number.isFinite(seed.c)
    ? { h: seed.h, c: seed.c, id: 'custom' }
    : null;
}

export function currentAccentSeed() {
  if (accentPreviewSeed) return accentPreviewSeed;
  const theme = loadTheme();
  if (theme.preset && theme.preset !== 'custom') {
    const seed = seedOf(theme.preset);
    /* seedOf falls back to amethyst rather than null, so a legacy preset id
       (cyan, indigo, mono, …) that has no rail counterpart resolves to the
       default seed for the WELLS only. The legacy preset itself is untouched
       and still paints the accent through theme.js's own resolution map. */
    return { h: seed.h, c: seed.c, id: theme.preset };
  }
  const base = seedOf(ACCENT_DEFAULT);
  return {
    h: Number.isFinite(theme.customHue) ? theme.customHue : base.h,
    c: Number.isFinite(theme.customChroma) ? theme.customChroma : base.c,
    id: 'custom',
  };
}

function isDark() {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  return document.documentElement.getAttribute('data-mode') === 'dark';
}

/* The floor the material bottoms out on, read back from what applyGlass()
   actually wrote rather than re-derived. The literal fallback is the
   contract's own per-theme number (ELEVATED-APP.html:6874), used only before
   the engine has run once. */
export function glassFloor() {
  if (typeof document !== 'undefined' && document.documentElement) {
    const v = document.documentElement.style.getPropertyValue('--glass-floor').trim();
    if (v) return v;
  }
  return isDark() ? '0.55' : '0.72';
}

/* ═══════════════════════════════════════════════════════════════════════════
   4 · BOOT

   One call seeds all three engines from the one store. Idempotent, and safe
   to call before any DOM exists — every engine below is a no-op without one.
   ═══════════════════════════════════════════════════════════════════════════ */

/* DESIGN-1.6 §2.6 (2026-09-25 optimize-16 w1d): Contrast: More is an
   Increase Contrast source in its own right, not only a material cap — the
   glass resolver stamps html[data-ic] from it, so the §2.6 IC recipe (solid
   chrome, no ambient, strong trailing edge) applies without the OS switch. */
function syncGlassA11y(s) {
  try {
    setGlassA11y({ inAppContrast: (s || getAppearance()).contrast === 'more' });
  } catch (_error) {
    /* the panel never fails because the material did */
  }
}

let themeListening = false;

export function initAppearance(opts) {
  const s = getAppearance();
  syncGlassA11y(s);
  initGlass({ level: effectiveGlassLevel(s), tier: opts && opts.tier });
  /* The one theme event (theme.js): a macOS Light/Dark flip under System, or
     a theme picked anywhere else, repaints this sheet's swatches and well
     readouts while it is open (they read the live mode). */
  if (!themeListening && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    themeListening = true;
    document.addEventListener('sa:theme-changed', () => {
      if (ui.open) repaint();
    });
  }
  initBackdrop({
    backdrop: s.backdrop,
    motion: s.motion,
    grain: s.grain,
    bdcolors: s.bdcolors,
    accentSeed: currentAccentSeed,
    onPersist: appearancePersist,
  });
  return s;
}

/* The persist sink U-04/U-05 hand off to. During a drag it keeps the value in
   memory and skips the write; the release flushes. That is what lets `input`
   preview "without persisting" without any engine needing a preview path. */
function appearancePersist(key, value) {
  saveAppearance({ [key]: value });
}

function beginDrag() {
  pendingFlushSuppressed = true;
}

function endDrag() {
  pendingFlushSuppressed = false;
  writeAppearance();
}

/* ═══════════════════════════════════════════════════════════════════════════
   5 · RETIRED CONTROLS — the disclosure, and the OD-V editorial pass

   SETTINGS-REFINED.html:578-584 draws six `na` rows and the verbatim footer
   "6 controls removed · 0 fields deleted". OD-V asks for one editorial pass
   so the surface stops contradicting itself about them. Two contradictions
   were in the drawn copy and both are fixed here, in copy only:

     1. the section subtitle said "Four controls" while the panel now carries
        far more than four (OD-AA approved Contrast, Surfaces, Translucency
        and Reset). The count line is REWRITTEN to carry no count — a number
        that has to be edited every time a control lands is a number that
        will be wrong.
     2. two of the six rows said "no control" while their stored value is
        still applied on every boot (chart palette, dark-mode variant, via
        screens/settings/appearance-vars.js). Each row now says which of the
        two it is, in its own words, instead of leaving the footer to carry
        the whole nuance.

   The `—` glyph is the register's six-glyph vocabulary for "not applicable".
   ═══════════════════════════════════════════════════════════════════════════ */

export const RETIRED_CONTROLS = [
  {
    label: 'Card style',
    note: 'Elevated / Outlined / Frosted — superseded by the flat containment system.',
    stored: false,
  },
  {
    label: 'Skin',
    note: 'The sidebar affordance that cycled skins was deleted with the old rail.',
    stored: false,
  },
  /* 2026-09-24 optimize-16: 'Chart palette' and 'Dark-mode variant' were
     here. Chart palette is a real control again ("Chart colours"), and the
     dark-mode variant is now a theme mode (Midnight) — neither is retired. */
  {
    label: 'Chart draw-in',
    note: 'The chart draw-in toggle. Its stored value still drives the charts.',
    stored: true,
  },
  {
    label: 'Collapse navigation rail',
    note: 'The rail it collapsed no longer exists.',
    stored: false,
  },
];

export const RETIRED_FOOTER = `${RETIRED_CONTROLS.length} controls removed · 0 fields deleted`;
export const RETIRED_FOOTER_NOTE =
  'If you set one of these before the ruling, your value still applies — there is simply no '
  + 'control left to change it. Saying so is cheaper than pretending the value is gone.';
/* The disclosure's own label, derived so it can never miscount. */
export const RETIRED_TOGGLE_LABEL = `Show the ${RETIRED_CONTROLS.length} removed controls`;
export const RETIRED_HIDE_LABEL = `Hide the ${RETIRED_CONTROLS.length} removed controls`;

/* ═══════════════════════════════════════════════════════════════════════════
   6 · PANEL-LOCAL UI STATE

   Two disclosures and the host. None of it is persisted: a disclosure that
   remembers it was open is a disclosure that opens on a surface the owner did
   not ask to see.
   ═══════════════════════════════════════════════════════════════════════════ */

const ui = { bdEdit: false, retired: false, host: null, open: false };

export const appearanceUiState = () => ({ ...ui, host: undefined });

/* ═══════════════════════════════════════════════════════════════════════════
   6b · TWO SURFACES, ONE STORE — the ID SCHEME and the CHANGE CHANNEL
   (audit F-12)

   Appearance is presented twice: this overlay sheet and Settings › Appearance
   (`screens/settings/sections/appearance.js`). Both are THIN VIEWS of the one
   store above, and `handleAppearanceAction` below stays the single write path.
   Two mechanisms keep them from lying to each other.

   1 · SCOPED IDS. Both surfaces used to emit the SAME six element ids
   (the accent hue/chroma readouts and sliders, the translucency readout and
   slider). When both were mounted, `document.getElementById` — which is
   document-wide and cannot be told which surface asked — repainted whichever
   one the markup happened to put first, so a drag on one surface wrote its
   preview into the other. Every id either surface emits is now namespaced by
   the SURFACE that emits it (`apov-…` here, `apset-…` in Settings), so the
   two id sets are disjoint by construction rather than by luck.

   2 · READOUTS ARE ADDRESSED BY ROLE, NOT BY ID. The live-preview painters
   below no longer look an id up; they select every node that DECLARES the
   role (`data-ap-out="glass"`, `data-ap-bd="val"`, …) and paint all of them.
   That is what makes the preview correct on both surfaces at once, and it is
   the reason the ids above may safely differ: nothing addresses them.

   3 · THE CHANGE CHANNEL. A repaint is host-local — this module repaints its
   own overlay host, and the Settings section re-renders the Settings body —
   so a COMMITTED write on one surface used to leave the other showing the
   old value until it was rebuilt for some other reason. Every commit now
   notifies subscribers, which is how the Settings section learns that the
   overlay wrote. Previews (`input`) deliberately do NOT notify: a re-render
   mid-drag destroys the range under the pointer.
   ═══════════════════════════════════════════════════════════════════════════ */

/** The per-surface id namespaces. One entry per surface, and no third. */
export const AP_SURFACES = Object.freeze({ overlay: 'apov', settings: 'apset' });

/** `apId('apov', 'hue-val')` → `'apov-hue-val'`. */
export function apId(surface, name) {
  return `${surface}-${name}`;
}

const OV = AP_SURFACES.overlay;

const changeListeners = new Set();

/**
 * Subscribe to COMMITTED appearance writes. Returns an unsubscribe function.
 * The callback receives `appearanceState()`.
 */
export function onAppearanceChange(fn) {
  if (typeof fn !== 'function') return () => {};
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

let notifying = false;

function notifyAppearanceChange() {
  if (notifying) return;
  notifying = true;
  try {
    changeListeners.forEach((fn) => {
      try {
        fn(appearanceState());
      } catch (_error) {
        /* one bad subscriber must not stop the others, or the write */
      }
    });
  } finally {
    notifying = false;
  }
}

/** Every node in the document carrying `attr="value"`, as a real array. */
function apNodes(attr, value) {
  if (typeof document === 'undefined' || !document.querySelectorAll) return [];
  return Array.prototype.slice.call(
    document.querySelectorAll(`[${attr}="${value}"]`),
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   7 · RENDER — pure string functions, contract order
   ═══════════════════════════════════════════════════════════════════════════ */

const e = escapeHtml;

function seg(action, label, options, active) {
  return `<div class="ap-seg" role="group" aria-label="${e(label)}">`
    + options.map(([value, name]) =>
      `<button type="button" data-action="${e(action)}" data-v="${e(value)}" `
      + `aria-pressed="${String(value) === String(active)}">${e(name)}</button>`).join('')
    + '</div>';
}

function row(label, right) {
  return `<div class="aprow"><span class="aprow-lab">${e(label)}</span>`
    + (right ? right : '') + '</div>';
}

function swatchStyle(seed) {
  return `background:${ok(isDark() ? 0.60 : 0.545, Math.min(seed.c, 0.175), seed.h)}`;
}

function railHtml(seeds, groupLabel, activeId) {
  return `<div class="rail-sw" role="group" aria-label="${e(groupLabel)}">`
    + seeds.map((s) =>
      `<button class="ap-sw" type="button" data-action="ap-accent" data-v="${e(s.id)}" `
      + `title="${e(`${s.name} — ${s.note}`)}" aria-label="${e(s.name)}" `
      + `aria-pressed="${activeId === s.id}" style="${e(swatchStyle(s))}"></button>`).join('')
    + '</div>';
}

/* ---- PANEL 1 · APPEARANCE ------------------------------------------------ */
function renderAppearanceSection() {
  const theme = loadTheme();
  const profile = loadProfile();
  const s = getAppearance();
  const seed = currentAccentSeed();
  const activeId = theme.preset && theme.preset !== 'custom' ? theme.preset : null;
  const clamp = accentClampNote();
  const reserve = accentReserveNote();
  const hue = Math.round(seed.h);
  const chroma = Math.round(seed.c * 1000);

  return '<div class="apsec">'
    + '<div class="aphead"><span class="kick">Appearance</span>'
    + '<span class="kick">this device</span></div>'

    + row('Theme')
    + seg('ap-theme', 'Theme', THEME_CHOICES.map((c) => [c.id, c.name]), themeChoiceOf(theme))

    /* ---- ACCENT · ten seeds and two sliders. A18 / OD-J: hue and chroma,
       NEVER a hex or RGB wheel — there is no RGB entry point in the engine
       below by construction, and there is none here either. */
    + '<div class="aphead ap-sub"><span class="kick">Accent</span>'
    + `<span class="kick">${e(activeId ? seedOf(activeId).name : 'Custom')}</span></div>`
    + railHtml(RAIL_PURPLE, 'Purple rail', activeId)
    + railHtml(RAIL_OTHER, 'Other seeds', activeId)
    + row('Hue', `<b id="${e(apId(OV, 'hue-val'))}" data-ap-out="hue">${e(String(hue))}</b>`)
    + `<input type="range" class="wsl" id="${e(apId(OV, 'hue'))}" data-action="ap-accent-hue" min="0" max="359" `
    + `value="${e(String(hue))}" aria-label="Accent hue" style="${e(hueTrack())}">`
    + row('Chroma', `<b id="${e(apId(OV, 'chroma-val'))}" data-ap-out="chroma">${e((seed.c).toFixed(3))}</b>`)
    + `<input type="range" class="wsl" id="${e(apId(OV, 'chroma'))}" data-action="ap-accent-chroma" min="0" `
    + `max="${e(String(Math.round(CHROMA_SLIDER_MAX * 1000)))}" value="${e(String(Math.min(chroma, Math.round(CHROMA_SLIDER_MAX * 1000))))}" `
    + 'aria-label="Accent chroma">'
    + '<p class="apnote">Values are OKLCH and clamped so white ink keeps its contrast floor at '
    + 'every hue — <b>the floor is not on the ballot.</b>'
    + (clamp ? ` ${e(clamp)}` : '')
    + (reserve ? ` ${e(reserve)}` : '')
    + '</p>'

    + row('Density')
    + seg('ap-density', 'Density', [['comfortable', 'Comfortable'], ['compact', 'Compact']],
      profile.density || 'comfortable')

    /* Liveliness (the motion setting) is one slider (1.9 Task 9); the row
       says its name once (R64) and the slider's own label is .sr-only. Its
       one handler, set-liveliness, is in screens/settings/liveliness.js. */
    + row('Liveliness')
    + livelinessControl(profile.motionId, { id: apId(OV, 'liveliness'), labelHidden: true })

    /* 2026-09-24 optimize-16 (item 63): promoted out of "Retired controls". */
    + row('Chart colours')
    + seg('ap-palette', 'Chart colours',
      CHART_PALETTE_DEFS.map((d) => [d.id, d.name]), chartPaletteOf(profile))
    + `<p class="apnote">${e(CHART_PALETTE_DEFS.map((d) => `${d.name}: ${d.desc}`).join(' '))}</p>`

    /* ---- CONTRAST · promoted out of the accent presets (OD-AA). It used to
       be reachable only by picking the "High Contrast" accent, which meant
       asking for more contrast cost you your accent. It is its own control
       now, and the ten-seed rail above carries no contrast seed. */
    + row('Contrast')
    + seg('ap-contrast', 'Contrast', [['system', 'System'], ['more', 'More']], s.contrast)
    + '<p class="apnote">More caps the material so type never sits on a busy surface — the same '
    + `cap this Mac's own <b>Increase Contrast</b> switch applies, available without turning that `
    + 'switch on for every app.</p>'
    + '</div>';
}

/* the hue track under the accent slider: nine stops of the same wheel the
   preset row samples, so the slider and the swatches cannot disagree. */
function hueTrack() {
  const L = isDark() ? 0.60 : 0.545;
  const out = [];
  for (let h = 0; h <= 360; h += 30) {
    out.push(`${ok(L, 0.14, h % 360)} ${Math.round(h / 3.6)}%`);
  }
  return `background:linear-gradient(90deg,${out.join(',')})`;
}

/* ---- PANEL 2 · MATERIALS ------------------------------------------------- */
function renderMaterialsSection() {
  const s = getAppearance();
  const g = Math.round(s.glass * 100);
  const std = Math.round(GLASS_STANDARD * 100);
  const solid = s.surfaces === 'solid';
  const capped = !solid && s.contrast === 'more' && s.glass > CONTRAST_CAP;

  return '<div class="apsec">'
    + '<div class="aphead"><span class="kick">Materials</span>'
    /* MEDIUM-4 · the last bare id on this surface. `areaOut` was written
       unnamespaced because components/glass.js looks the readout up by literal
       id, and renaming it meant touching that file — so it was carried as a
       documented exemption in tests/settings-u35-truth.test.js instead. The
       exemption is retired: the id joins the `apov-` namespace like every
       other id here, and glass.js now resolves the readout by namespace rather
       than by one hardcoded string. */
    + `<span id="${e(apId(OV, 'area-out'))}" class="kick"></span></div>`

    /* OD-W · the OS-independent reduced-transparency toggle. */
    + row('Surfaces')
    + seg('ap-surfaces', 'Surfaces', [['glass', 'Glass'], ['solid', 'Solid']], s.surfaces)
    + '<p class="apnote">Solid turns the material off for this app only, without touching '
    + 'this Mac’s own <b>Reduce Transparency</b> setting. That setting still works and still '
    + 'wins on its own — either one alone is enough.</p>'

    /* THE SPECIMEN, above the slider deliberately: the control should read as
       "this is the thing you are moving", not be discovered afterwards.
       `.lg--specimen` is U-04's one nested-glass carve-out and paints its own
       opaque swatch beneath itself. */
    + row('Material preview', '<b class="kick">built-in swatch</b>')
    + '<div class="spec">'
    + '<div class="specsw" aria-hidden="true"></div>'
    + '<div class="specglass lg lg--specimen" data-glass aria-hidden="true">'
    + '<div class="lg__content">glass</div>'
    + '</div>'
    + '</div>'
    + '<p class="apnote">The tile is the <b>real material</b>, full filter chain, over a fixed '
    + 'swatch. Watch the grid lines <b>bow as they cross its edge</b> — that bend is the '
    + 'refraction, and it is the thing the slider below moves.</p>'

    /* OD-M · the translucency slider exposes its floor. */
    + row('Translucency', `<b id="${e(apId(OV, 'glass-val'))}" data-ap-out="glass">${e(glassLabel(s.glass))} · ${e(String(g))}%</b>`)
    + `<input type="range" id="${e(apId(OV, 'glass'))}" data-ap-ctl="glass" min="0" max="100" value="${e(String(g))}" `
    + `list="${e(apId(OV, 'glass-ticks'))}" aria-label="Translucency" aria-valuetext="${e(glassLabel(s.glass))}" `
    + `data-action="ap-glass"${solid ? ' disabled' : ''}>`
    + `<datalist id="${e(apId(OV, 'glass-ticks'))}"><option value="0"></option><option value="${e(String(std))}">`
    + '</option><option value="100"></option></datalist>'
    + `<div class="gscale" style="grid-template-columns:${e(String(std))}fr ${e(String(100 - std))}fr">`
    + '<span class="lo"><em>Matte</em><em class="mid">Standard</em></span>'
    + '<span class="end">Showcase</span></div>'
    /* F-25 (1.9 D Task 6, S2): past .75 the chrome tint switches to Clear (chromeTintOf); cards stay opaque. */
    + '<p class="apnote">This control sets the weight of the material on the <b>chrome</b> — '
    + 'top bar, view switchers, the settings rail, menus and sheets. It reaches full weight at '
    + '<b>Standard</b>, which is the default.</p>'
    + '<p class="apnote">Past 75% the sidebar and toolbar switch to Clear: more of the colour behind them shows through. Content cards stay opaque.</p>'
    + `<p class="apnote">The scale runs across the <b>legal band</b>, not to fully transparent — `
    + `0% is solid and the chrome bottoms out on this theme’s opacity floor `
    + `(<b>${e(glassFloor())}</b>), so the control cannot reach an illegal state. The area `
    + 'readout above counts <b>live backdrop-filter passes</b>; quiet cards carry none, which '
    + 'is why the number stays flat above Standard.</p>'
    + (solid
      ? '<p class="apclamp">Surfaces is set to <b>Solid</b>, so the material is off and this '
        + 'slider is inactive. Its position is kept and applies again the moment you switch '
        + 'back to Glass.</p>'
      : '')
    + (capped
      ? `<p class="apclamp">Contrast is set to <b>More</b>, so the material is capped at `
        + `<b>${e(String(Math.round(CONTRAST_CAP * 100)))}%</b>. The slider keeps the position `
        + 'you set and applies it again when Contrast returns to System.</p>'
      : '')
    + '</div>';
}

/* ---- PANEL 3 · WINDOW COLOUR ---------------------------------------------
   DESIGN-1.6 §2.3 (2026-09-25 optimize-16 w1d): the animated field and its
   four characters are retired, so their pickers (character tiles, Animated
   backgrounds, Grain) are gone from this sheet — a control that does nothing
   is worse than none. What remains is the one thing the wells still do: they
   colour the static ambient under the sidebar and toolbar. The handlers for
   the retired actions stay one release for stored-state compatibility; unit
   3.2 deletes them. */
function renderBackdropSection() {
  return '<div class="apsec">'
    + '<div class="aphead"><span class="kick">Window colour</span></div>'
    + '<p class="apnote">The colour under the sidebar and toolbar. It follows your accent '
    + 'unless you pick your own, and it never changes with your data.</p>'
    + `<button class="ap-btn bdmore" type="button" data-action="ap-bdcust" `
    + `aria-expanded="${ui.bdEdit ? 'true' : 'false'}">`
    + (ui.bdEdit ? 'Hide colours' : 'Customize colours…') + '</button>'
    + (ui.bdEdit ? renderBdEditor() : '')
    + '</div>';
}

/* ---- THE DEEP COLOUR EDITOR ---------------------------------------------- */
function bdWellSwatch(w) {
  return `background:${ok(isDark() ? 0.46 : 0.84, Math.min(Math.max(w.c, 0), BD_C_CEIL), w.h)}`;
}

/* the chroma track shows its OWN clamp: the legal band ends at 67% of the
   travel and the tail past it is the part that will be pulled back. */
function bdChromaTrack(h) {
  const L = isDark() ? 0.46 : 0.84;
  return `background:linear-gradient(90deg,${ok(L, 0, h)},${ok(L, BD_C_CEIL, h)} 67%,${ok(L, 0.26, h)})`;
}

function bdHueTrack() {
  const L = isDark() ? 0.50 : 0.80;
  const out = [];
  for (let h = 0; h <= 360; h += 30) out.push(`${ok(L, 0.14, h % 360)} ${Math.round(h / 3.6)}%`);
  return `background:linear-gradient(90deg,${out.join(',')})`;
}

/**
 * The SHORTEST WAY ROUND THE WHEEL between two hues, in degrees: 0 when they
 * are the same hue, 180 when they are opposite. Exported so the pressed-state
 * rule below can be asserted directly, including across the 0/359 seam.
 *
 * AUDIT F-36. The hue-preset swatches used this exact arithmetic but compared
 * it the wrong way round (`> 176`), which pressed the swatch furthest from the
 * well's hue and left the MATCHING swatch unpressed — the control reported the
 * opposite of what it had done, on the one row whose only job is to say which
 * hue is selected. The distance was always right; the comparison was not.
 */
export function hueDistance(a, b) {
  return Math.abs(((Number(a) - Number(b) + 540) % 360) - 180);
}

/**
 * How close a preset must sit to the well's hue to read as SELECTED. Presets
 * are far further apart than this, so the band only ever admits the swatch the
 * well is actually on (a rounded degree of slack, not a neighbourhood).
 */
export const HUE_MATCH_DEGREES = 4;

export function isHuePresetActive(wellHue, preset) {
  return hueDistance(wellHue, preset) < HUE_MATCH_DEGREES;
}

function bdDots(wells) {
  return '<span class="dots">'
    + wells.slice(0, 4).map((x) => `<i style="${e(bdWellSwatch(x))}"></i>`).join('')
    + '</span>';
}

export function renderBdEditor() {
  const id = getBackdrop();
  const spec = bdSpec(id);
  const w = bdWorking();
  const cws = BD_COLORWAYS[id] || [];
  const acc = [];
  for (let i = 0; i < spec.wells; i++) acc.push(bdAccentWell(i));
  const named = w.cw ? (cws.find((c) => c.id === w.cw) || {}).name : null;

  let h = '<div class="bdedit">'
    + `<p class="apnote ap-flush">${e(spec.blurb)}</p>`
    + row('Colourway', `<b class="kick">${e(w.mode === 'accent' ? 'follow accent' : (named || 'custom'))}</b>`)
    + '<div class="cwrow" role="group" aria-label="Colourway">'
    + `<button class="cwchip" type="button" data-action="ap-bdcw" data-v="accent" `
    + `aria-pressed="${w.mode === 'accent'}">${bdDots(acc)}Follow accent</button>`
    + cws.map((c) =>
      `<button class="cwchip" type="button" data-action="ap-bdcw" data-v="${e(c.id)}" `
      + `title="${e(`${c.name} — ${c.note}`)}" `
      + `aria-pressed="${w.mode === 'custom' && w.cw === c.id}">`
      + `${bdDots(c.wells)}${e(c.name)}</button>`).join('')
    + '</div>';

  for (let i = 0; i < spec.wells; i++) {
    const wl = w.wells[i];
    const hv = Math.round(wl.h);
    const cv = Math.round(wl.c * 1000);
    h += '<div class="well">'
      + `<div class="wlab"><span><i class="wdot" id="${e(apId(OV, `well-${i}-dot`))}" `
      + `data-ap-bd="dot" data-i="${e(String(i))}" style="${e(bdWellSwatch(wl))}"></i>`
      + `${e(spec.labels[i])}</span>`
      /* the readout is what is APPLIED, i.e. post-clamp; the slider handle
         stays where the hand put it, which is the only combination that makes
         the clamp line legible rather than mysterious. */
      + `<b id="${e(apId(OV, `well-${i}-val`))}" data-ap-bd="val" data-i="${e(String(i))}">H ${e(String(hv))} · C `
      + `${e(Math.min(cv / 1000, BD_C_CEIL).toFixed(3))}</b></div>`
      + '<div class="hrow">'
      + BD_HUE_PRESETS.map((p) =>
        `<button class="hsw" type="button" data-action="ap-bdwell" data-i="${e(String(i))}" `
        + `data-h="${e(String(p))}" aria-label="Hue ${e(String(p))}" `
        + `aria-pressed="${isHuePresetActive(hv, p)}" `
        + `style="${e(bdWellSwatch({ h: p, c: Math.min(wl.c || 0.13, BD_C_CEIL) }))}"></button>`).join('')
      + '</div>'
      + `<input type="range" class="wsl" data-action="ap-bdhue" data-i="${e(String(i))}" min="0" `
      + `max="359" value="${e(String(hv))}" aria-label="${e(`${spec.labels[i]} hue`)}" `
      + `style="${e(bdHueTrack())}">`
      + `<input type="range" class="wsl" id="${e(apId(OV, `well-${i}-chroma`))}" `
      + `data-ap-bd="ct" data-action="ap-bdchroma" `
      + `data-i="${e(String(i))}" min="0" max="260" value="${e(String(cv))}" `
      + `aria-label="${e(`${spec.labels[i]} chroma`)}" style="${e(bdChromaTrack(hv))}">`
      + '</div>';
  }

  if (spec.extra) {
    h += '<div class="well">'
      + `<div class="wlab"><span>${e(spec.extra.name)}</span>`
      + `<b id="${e(apId(OV, 'well-extra-val'))}" data-ap-bd="extra">`
      + `${e(String(Math.round(w.extra)))}${e(spec.extra.unit || '')}</b></div>`
      + `<input type="range" class="wsl" data-action="ap-bdextra" min="${e(String(spec.extra.min))}" `
      + `max="${e(String(spec.extra.max))}" value="${e(String(Math.round(w.extra)))}" `
      + `aria-label="${e(spec.extra.name)}">`
      + `<p class="apnote ap-flush">${e(spec.extra.hint)}</p>`
      + '</div>';
  }

  const clamp = backdropClampNote();
  h += `<p class="bdclamp" id="${e(apId(OV, 'bd-clamp'))}" data-ap-bd="clamp"`
    + `${clamp ? '' : ' hidden'}>${e(clamp || '')}</p>`
    + '<p class="apnote">A well carries a <b>hue and a chroma</b> — never a lightness. The '
    + 'substrate’s lightness band, the luminance veil under it and this theme’s opacity floor '
    + `are <b>not on the ballot</b> and no pick here can reach them. Chroma past `
    + `<b>${e(String(BD_C_CEIL))}</b> is pulled back to the same ceiling the accent rail runs, `
    + 'and it says so when it does. Saved for '
    + `<b>${e(backdropOf(id).name)}</b> in <b>${e(isDark() ? 'dark' : 'light')}</b> only — the `
    + 'other character/theme pairs keep their own.</p>'
    + '<div class="apactions">'
    + '<button class="ap-btn" type="button" data-action="ap-bdreset">Reset to follow accent</button>'
    + '</div>'
    + '</div>';
  return h;
}

/* ---- THE RETIRED-CONTROLS DISCLOSURE ------------------------------------- */
function renderRetiredSection() {
  return '<div class="apsec">'
    + '<div class="aphead"><span class="kick">Retired controls</span>'
    + '<span class="kick">value may still apply</span></div>'
    + `<button class="ap-btn bdmore" type="button" data-action="ap-retired" `
    + `aria-expanded="${ui.retired ? 'true' : 'false'}" aria-controls="${e(apId(OV, 'retired-list'))}">`
    + e(ui.retired ? RETIRED_HIDE_LABEL : RETIRED_TOGGLE_LABEL) + '</button>'
    + `<div class="apretired" id="${e(apId(OV, 'retired-list'))}"${ui.retired ? '' : ' hidden'}>`
    + RETIRED_CONTROLS.map((r) =>
      '<div class="aprrow">'
      + '<span class="aprglyph" aria-hidden="true">—</span>'
      + `<span class="aprlab">${e(r.label)}</span>`
      + `<span class="aprval">${e(r.stored ? 'no control · stored value applies' : 'no control')}</span>`
      + `<span class="aprhelp">${e(r.note)}</span>`
      + '</div>').join('')
    + `<p class="aprfoot"><b>${e(RETIRED_FOOTER)}</b></p>`
    + `<p class="apnote ap-flush">${e(RETIRED_FOOTER_NOTE)}</p>`
    + '</div>'
    + '</div>';
}

/* ---- THE WHOLE SURFACE --------------------------------------------------- */
export function renderAppearancePanel() {
  return '<div class="lg__content">'
    + renderAppearanceSection()
    + renderMaterialsSection()
    + renderBackdropSection()
    + renderRetiredSection()
    + '<div class="apsec apactions apfoot">'
    + '<button class="ap-btn" type="button" data-action="ap-reset">Reset appearance</button>'
    + '</div>'
    + '</div>';
}

/* ═══════════════════════════════════════════════════════════════════════════
   8 · MOUNT / OPEN / CLOSE

   The panel is a Z3 OVERLAY and a SIBLING of its capsule group — never a
   child of a `.lg` (A23 / U-04 §2.2's Z5 hard zero). `isPanelNested()` is the
   mechanical form of that rule, exported so a verifier can assert it without
   reading CSS.
   ═══════════════════════════════════════════════════════════════════════════ */

export const APPEARANCE_HOST_CLASSES = ['pop', 'lg', 'lg--overlay'];

export function isPanelNested(host) {
  if (!host || typeof host.parentElement === 'undefined') return false;
  const parent = host.parentElement;
  return !!(parent && typeof parent.closest === 'function' && parent.closest('.lg'));
}

const wired = typeof WeakSet === 'function' ? new WeakSet() : null;

export function mountAppearancePanel(host) {
  if (!host) return null;
  ui.host = host;

  for (const c of APPEARANCE_HOST_CLASSES) {
    if (host.classList && !host.classList.contains(c)) host.classList.add(c);
  }
  if (typeof host.setAttribute === 'function') {
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-label', 'Appearance');
  }

  const nested = isPanelNested(host);
  if (nested && typeof console !== 'undefined' && console.warn) {
    /* Not thrown: refusing to mount would hide the defect rather than report
       it. The material's own rule (`.lg .lg:not(.lg--specimen)` kills the
       inner lens) already makes a nested panel render wrong; this says why. */
    console.warn('[appearance] panel host is inside a .lg — the sheet must be a SIBLING of its capsule group (A23).');
  }

  /* SCROLL KEEP (owner bug 2026-08-24: "every time I change a setting it
     resets the window back to the top"). The sheet's scroller is the
     .lg__content THIS swap emits, so every repaint() destroyed it and
     scrollTop collapsed to 0 — with Materials/Backdrop below the fold, every
     commit down there threw the user back to the Theme row. repaint() runs
     outside render(), so the app's [data-scroll-preserve] pass can never see
     this node; the fix is the local save/restore idiom capture-panel/panel.js
     already uses. Clamped, because a commit can change the sheet's height
     (e.g. ap-bdcust expanding the colour editor) — the EX-10 hazard. */
  const prevScroller = typeof host.querySelector === 'function' ? host.querySelector('.lg__content') : null;
  const keepScrollTop = prevScroller ? (prevScroller.scrollTop || 0) : 0;

  host.innerHTML = renderAppearancePanel();

  if (keepScrollTop > 0 && typeof host.querySelector === 'function') {
    const nextScroller = host.querySelector('.lg__content');
    if (nextScroller) {
      const max = Math.max(0, (nextScroller.scrollHeight || 0) - (nextScroller.clientHeight || 0));
      nextScroller.scrollTop = max ? Math.min(keepScrollTop, max) : keepScrollTop;
    }
  }

  /* the engine's opt-in marker, re-armed on every render exactly as the
     contract does (ELEVATED-APP.html:6896-6900): the layer siblings were
     replaced by innerHTML, so the node has to be re-registered. */
  if (host.dataset) host.dataset.lgMounted = '';
  if (typeof host.removeAttribute === 'function') host.removeAttribute('data-lg-id');
  if (typeof host.setAttribute === 'function') host.setAttribute('data-glass', '');

  if (wired && !wired.has(host)) {
    wired.add(host);
    const route = (eventType) => (event) => {
      const target = event.target && event.target.closest
        ? event.target.closest('[data-action]') : null;
      if (!target) return;
      if (!String(target.dataset.action || '').startsWith('ap-')) return;
      handleAppearanceAction(target, eventType);
    };
    host.addEventListener('click', route('click'));
    host.addEventListener('input', route('input'));
    host.addEventListener('change', route('change'));
  }

  try {
    glassScan();
    glassSettle();
    areaBudget();
  } catch (_error) {
    /* the panel must never fail to render because the material did */
  }

  return { nested, host };
}

export function openAppearance(host) {
  const el = host || ui.host;
  if (!el) return null;
  ui.open = true;
  if (typeof el.removeAttribute === 'function') el.removeAttribute('hidden');
  const mounted = mountAppearancePanel(el);
  return mounted;
}

export function closeAppearance(host) {
  const el = host || ui.host;
  ui.open = false;
  if (el && typeof el.setAttribute === 'function') el.setAttribute('hidden', '');
  return ui.open;
}

export function toggleAppearance(host) {
  return ui.open ? closeAppearance(host) : openAppearance(host);
}

export const isAppearanceOpen = () => ui.open;

function repaint() {
  /* every repaint is a commit boundary: a lingering drag-preview seed must
     never outlive the drag that made it (e.g. a preset click mid-drag). */
  setAccentPreviewSeed(null);
  if (ui.host) mountAppearancePanel(ui.host);
}

/* ═══════════════════════════════════════════════════════════════════════════
   9 · THE DELEGATED HANDLER

   One function, every control. Exported so the shell can route into it from
   its own dispatcher in W4 without this module having to know the shell
   exists. Every branch does the same three things in the same order:
   WRITE the store, APPLY the engine, then REPAINT — never the reverse, so a
   readout can never show a value the document does not carry.
   ═══════════════════════════════════════════════════════════════════════════ */

function reapply(theme, profile) {
  applyTheme(theme);
  applyProfile(profile || {});
  applyAppearanceVars(profile || {}, theme, getAppearance());
}

/* first touch promotes the working conf to a real saved custom palette */
function bdEnsure() {
  const conf = bdConf();
  if (conf && conf.mode === 'custom') return { ...conf, wells: (conf.wells || []).slice() };
  const w = bdWorking();
  return { mode: 'custom', cw: w.cw || null, wells: w.wells.slice(), extra: w.extra };
}

/* the cheap repaint used during a drag: no re-render, no focus loss. */
export function paintBdReadouts() {
  if (typeof document === 'undefined') return;
  const spec = bdSpec(getBackdrop());
  const w = bdWorking();
  for (let i = 0; i < spec.wells; i++) {
    const wl = w.wells[i];
    if (!wl) continue;
    const text = `H ${Math.round(wl.h)} · C ${Math.min(wl.c, BD_C_CEIL).toFixed(3)}`;
    apWellNodes('val', i).forEach((n) => { n.textContent = text; });
    apWellNodes('dot', i).forEach((n) => n.setAttribute('style', bdWellSwatch(wl)));
    apWellNodes('ct', i).forEach((n) => n.setAttribute('style', bdChromaTrack(Math.round(wl.h))));
  }
  if (spec.extra) {
    const text = Math.round(w.extra) + (spec.extra.unit || '');
    apNodes('data-ap-bd', 'extra').forEach((n) => { n.textContent = text; });
  }
  const note = backdropClampNote();
  apNodes('data-ap-bd', 'clamp').forEach((n) => {
    n.textContent = note || '';
    n.hidden = !note;
  });
}

/* Every node carrying a well readout ROLE for well `i`, on every surface. */
function apWellNodes(role, i) {
  return apNodes('data-ap-bd', role).filter((n) => {
    const idx = n.dataset ? n.dataset.i : (n.getAttribute ? n.getAttribute('data-i') : null);
    return String(idx) === String(i);
  });
}

function paintGlassReadout(level) {
  const text = `${glassLabel(level)} · ${Math.round(level * 100)}%`;
  apNodes('data-ap-out', 'glass').forEach((n) => { n.textContent = text; });
  apNodes('data-ap-ctl', 'glass').forEach((n) => n.setAttribute('aria-valuetext', glassLabel(level)));
}

/**
 * THE SINGLE WRITE PATH, and the one place a commit is announced.
 *
 * `applyAppearanceAction` below is the switch itself, unchanged in behaviour.
 * This wrapper exists so that EVERY committing branch — not thirteen
 * hand-maintained call sites inside it — tells the other surface that the
 * store moved (§6b). A preview (`input`) is deliberately not a commit.
 */
export function handleAppearanceAction(target, eventType) {
  const handled = applyAppearanceAction(target, eventType);
  if (handled && eventType !== 'input') notifyAppearanceChange();
  return handled;
}

function applyAppearanceAction(target, eventType) {
  if (!target || !target.dataset) return false;
  const action = target.dataset.action;
  const v = target.dataset.v;
  const kind = eventType || 'click';

  switch (action) {
    /* ---- theme ---------------------------------------------------------- */
    case 'ap-theme': {
      if (kind !== 'click' || THEME_MODES.indexOf(v) < 0) return false;
      const theme = themeFromChoice(loadTheme(), v);
      saveTheme(theme);
      reapply(theme, loadProfile());
      /* the theme decides which per-theme backdrop palette is in force, so
         the substrate has to re-resolve before the panel re-reads it. */
      setBackdrop(getBackdrop());
      repaint();
      return true;
    }

    /* ---- accent seed ---------------------------------------------------- */
    case 'ap-accent': {
      if (kind !== 'click' || !v) return false;
      const theme = { ...loadTheme(), preset: v, customHue: null, customChroma: null };
      saveTheme(theme);
      reapply(theme, loadProfile());
      setBackdrop(getBackdrop());
      repaint();
      return true;
    }

    /* ---- accent hue / chroma · two-phase -------------------------------- */
    case 'ap-accent-hue':
    case 'ap-accent-chroma': {
      const seed = currentAccentSeed();
      const raw = Number(target.value);
      if (!Number.isFinite(raw)) return false;
      const hue = action === 'ap-accent-hue' ? raw : seed.h;
      const chroma = action === 'ap-accent-chroma'
        ? Math.min(raw / 1000, CHROMA_SLIDER_MAX) : Math.min(seed.c, CHROMA_SLIDER_MAX);

      if (kind === 'input') {
        /* preview: accent family AND the follow-accent substrate, no persist,
           no re-render. The preview seed makes currentAccentSeed() — the
           backdrop's accent provider — return the dragged value, and
           applySubstrateColor() re-derives the wells from it, so the field
           follows the thumb instead of jumping on release. */
        setAccentPreviewSeed({ h: hue, c: chroma });
        applyAccent({ hue, chroma, dark: isDark() });
        applySubstrateColor();
        /* addressed by ROLE, so both surfaces preview together — see §6b */
        apNodes('data-ap-out', 'hue').forEach((n) => { n.textContent = String(Math.round(hue)); });
        apNodes('data-ap-out', 'chroma').forEach((n) => { n.textContent = chroma.toFixed(3); });
        return true;
      }
      setAccentPreviewSeed(null);
      const theme = {
        ...loadTheme(), preset: 'custom', customHue: hue, customChroma: chroma,
      };
      saveTheme(theme);
      reapply(theme, loadProfile());
      setBackdrop(getBackdrop());
      repaint();
      return true;
    }

    /* ---- density --------------------------------------------------------- */
    case 'ap-density': {
      if (kind !== 'click' || DENSITIES.indexOf(v) < 0) return false;
      const profile = { ...loadProfile(), density: v };
      saveProfile(profile);
      reapply(loadTheme(), profile);
      repaint();
      return true;
    }

    /* ---- chart palette (optimize-16 item 63) ----------------------------- */
    case 'ap-palette': {
      if (kind !== 'click' || CHART_PALETTES.indexOf(v) < 0) return false;
      const profile = { ...loadProfile(), chartPalette: v };
      saveProfile(profile);
      reapply(loadTheme(), profile);
      repaint();
      return true;
    }

    /* ---- contrast / surfaces · the two OD-AA additions ------------------- */
    case 'ap-contrast': {
      if (kind !== 'click' || CONTRAST_MODES.indexOf(v) < 0) return false;
      const s = saveAppearance({ contrast: v });
      syncGlassA11y(s);
      setGlassLevel(effectiveGlassLevel(s));
      repaint();
      return true;
    }
    case 'ap-surfaces': {
      if (kind !== 'click' || SURFACE_MODES.indexOf(v) < 0) return false;
      const s = saveAppearance({ surfaces: v });
      setGlassLevel(effectiveGlassLevel(s));
      repaint();
      return true;
    }

    /* ---- the material slider · two-phase -------------------------------- */
    case 'ap-glass': {
      const pos = clamp01(Number(target.value) / 100, GLASS_DEFAULT);
      if (kind === 'input') {
        beginDrag();
        saveAppearance({ glass: pos });
        setGlassLevel(effectiveGlassLevel(), { dragging: true });
        paintGlassReadout(pos);
        return true;
      }
      saveAppearance({ glass: pos });
      endDrag();
      setGlassLevel(effectiveGlassLevel());
      paintGlassReadout(pos);
      areaBudget();
      repaint();
      return true;
    }

    /* ---- backdrop character --------------------------------------------- */
    case 'ap-backdrop': {
      if (kind !== 'click' || !v) return false;
      setBackdrop(v);
      repaint();
      return true;
    }
    case 'ap-bdcust': {
      if (kind !== 'click') return false;
      ui.bdEdit = !ui.bdEdit;
      repaint();
      return true;
    }
    /* Absolute On/Off values, validated at the shared behavior seam. */
    case 'ap-bdmotion': {
      if (kind !== 'click' || BACKDROP_MOTIONS.indexOf(v) < 0) return false;
      setBackdropMotion(v);
      repaint();
      return true;
    }
    /* AUDIT F-12 · ONE VOCABULARY FOR GRAIN. `ap-grain` takes the ABSOLUTE
       value the click asks for — `'1'` on, `'0'` off — and both surfaces now
       emit it that way (the overlay's segmented pair here, the same segmented
       pair in Settings, which previously carried a NEXT-value toggle key).
       The guard is what makes the vocabulary load-bearing rather than
       conventional: an `ap-grain` click that carries no value used to fall
       through `v === '1'` and turn grain OFF, so any future caller that got
       the dialect wrong would silently have had a one-way control. */
    case 'ap-grain': {
      if (kind !== 'click' || (v !== '1' && v !== '0')) return false;
      setGrain(v === '1');
      repaint();
      return true;
    }

    /* ---- the deep colour editor ----------------------------------------- */
    case 'ap-bdcw': {
      if (kind !== 'click' || !v) return false;
      if (v === 'accent') {
        resetBackdropColors();
      } else {
        const cws = BD_COLORWAYS[getBackdrop()] || [];
        const cw = cws.find((c) => c.id === v);
        if (!cw) return false;
        const spec = bdSpec(getBackdrop());
        const wells = cw.wells.slice(0, spec.wells).map((x) => ({ h: x.h, c: x.c }));
        while (wells.length < spec.wells) wells.push(bdAccentWell(wells.length));
        setBackdropColors({
          mode: 'custom',
          cw: cw.id,
          wells,
          extra: typeof cw.extra === 'number' ? cw.extra : (spec.extra ? spec.extra.def : 100),
        });
      }
      repaint();
      return true;
    }
    case 'ap-bdwell': {
      if (kind !== 'click') return false;
      const i = Number(target.dataset.i);
      const h = Number(target.dataset.h);
      if (!Number.isFinite(i) || !Number.isFinite(h)) return false;
      const conf = bdEnsure();
      const wells = conf.wells.slice();
      const cur = wells[i] || bdAccentWell(i);
      wells[i] = { h, c: cur.c };
      setBackdropColors({ ...conf, cw: null, wells });
      repaint();
      return true;
    }
    case 'ap-bdhue':
    case 'ap-bdchroma': {
      const i = Number(target.dataset.i);
      const raw = Number(target.value);
      if (!Number.isFinite(i) || !Number.isFinite(raw)) return false;
      const conf = bdEnsure();
      const wells = conf.wells.slice();
      const cur = wells[i] || bdAccentWell(i);
      wells[i] = action === 'ap-bdhue'
        ? { h: raw, c: cur.c }
        : { h: cur.h, c: raw / 1000 };
      if (kind === 'input') beginDrag();
      setBackdropColors({ ...conf, cw: null, wells });
      if (kind === 'input') {
        paintBdReadouts();
        return true;
      }
      endDrag();
      repaint();
      return true;
    }
    case 'ap-bdextra': {
      const raw = Number(target.value);
      if (!Number.isFinite(raw)) return false;
      const conf = bdEnsure();
      if (kind === 'input') beginDrag();
      setBackdropColors({ ...conf, extra: raw });
      if (kind === 'input') {
        paintBdReadouts();
        return true;
      }
      endDrag();
      repaint();
      return true;
    }
    case 'ap-bdreset': {
      if (kind !== 'click') return false;
      resetBackdropColors();
      repaint();
      return true;
    }

    /* ---- disclosures + reset -------------------------------------------- */
    case 'ap-retired': {
      if (kind !== 'click') return false;
      ui.retired = !ui.retired;
      repaint();
      return true;
    }
    case 'ap-reset': {
      if (kind !== 'click') return false;
      resetAppearance();
      repaint();
      return true;
    }

    default:
      return false;
  }
}

/* ═══════════════════════════════════════════════════════════════════════════
   10 · RESET

   Resets the APPEARANCE surface only. It restores the ruled defaults for
   every control this panel owns and it deliberately does NOT clear anything
   else in `sa_theme` / `sa_profile` — a reset button that quietly discards a
   value it does not present is the same defect as a control that hides one.
   ═══════════════════════════════════════════════════════════════════════════ */

export function resetAppearance() {
  const theme = {
    ...loadTheme(),
    mode: 'light',
    darkTone: 'dusk',
    preset: ACCENT_DEFAULT,
    customHue: null,
    customChroma: null,
  };
  saveTheme(theme);

  /* optimize-16 (item 63): the promoted chart palette is on this surface now,
     so Reset restores its default too. */
  const profile = {
    ...loadProfile(),
    density: 'comfortable',
    motionId: 'standard',
    chartPalette: 'default',
  };
  saveProfile(profile);

  store = { ...DEFAULT_APPEARANCE, bdcolors: {} };
  writeAppearance();

  reapply(theme, profile);
  syncGlassA11y(getAppearance());
  setGlassLevel(effectiveGlassLevel());

  /* RE-SEED, do not reset field by field. `setBackdropColors(null)` clears
     only the ACTIVE backdrop+theme key, so the eight OTHER character/theme
     palettes would survive a "Reset appearance" and be written straight back
     out by the next persist. initBackdrop replaces the whole map (it is
     idempotent and re-applies), which is the only way to make the reset mean
     what it says. */
  initBackdrop({
    backdrop: DEFAULT_APPEARANCE.backdrop,
    motion: DEFAULT_APPEARANCE.motion,
    grain: DEFAULT_APPEARANCE.grain,
    bdcolors: {},
    accentSeed: currentAccentSeed,
    onPersist: appearancePersist,
  });
  writeAppearance();
  ui.bdEdit = false;
  ui.retired = false;
  rememberCurrentDisplay();
  return getAppearance();
}

/* Read-only snapshot for a verifier / the Settings mirror. Everything a
   caller needs to assert the panel's state without touching localStorage. */
export function appearanceState() {
  return {
    ...getAppearance(),
    effectiveGlass: effectiveGlassLevel(),
    engineGlass: getGlassLevel(),
    glassFloor: glassFloor(),
    backdrop: getBackdrop(),
    backdropMotion: getBackdropMotion(),
    grain: getGrain(),
    bdcolors: getBdColors(),
    still: isStill(),
    accent: currentAccentSeed(),
    dark: isDark(),
  };
}

/* ═══════════════════════════════════════════════════════════════════════════
   11 · THE CUSTOMIZER API (1.6 B4)

   The Customizer sheet (overlays/customizer.js) and Settings › Appearance both
   turn the same dials through these functions, so there is ONE store, ONE set
   of clamps and ONE apply path:

     setCustom(patch)      one control → store → tokens → glass → memory
     setMotion(id)         sa_profile.motionId ('standard'|'reduced'|'instant'…)
     setPalette(id)        sa_profile.chartPalette ('colorblind' → html[data-cvd])
     applyPreset(id)       a whole PRESET, plus its Text size for THIS display
     resetCustomizer()     defaults, and Text size back to 100%
     snapshotAppearance()  what Revert restores (taken when the sheet opens)
     restoreAppearance(s)  Revert / Esc
     textSize / setTextSize   the window zoom main owns (electron/app-menu.js)

   TEXT SIZE is webContents zoom, never a token, and is reached over the
   existing Text size path (IPC TEXT_SIZE, which drives the same controller the
   View menu does). It is remembered per display by main; the OTHER preset
   fields are remembered per display here (DISPLAYS_KEY, appearance-model.js),
   so "Presenting on a TV" follows the window onto the TV and back.
   ═══════════════════════════════════════════════════════════════════════════ */

const textApi = () => (typeof window !== 'undefined' && window.api && window.api.textSize) || null;

/** Last Text size factor main reported (the Settings row draws from it synchronously). */
let textSizeCache = 1;
export function cachedTextSize() { return textSizeCache; }

/** Re-read main's factor; tell subscribers only when it changed. */
export async function refreshTextSize() {
  const t = await readTextSize();
  if (t && t.factor !== textSizeCache) {
    textSizeCache = t.factor;
    notifyAppearanceChange();
  }
  return textSizeCache;
}

/** The window's Text size factor and display id, or null outside Electron. */
export async function readTextSize() {
  const api = textApi();
  if (!api || typeof api.get !== 'function') return null;
  try {
    const r = await api.get();
    if (!r || !Number.isFinite(Number(r.factor))) return null;
    textSizeCache = Number(r.factor);
    return { factor: textSizeCache, displayId: r.displayId || null };
  } catch (_error) {
    return null;
  }
}

/** Ask main for a Text size step. Never throws; resolves the applied factor or null. */
export async function setTextSize(factor) {
  const api = textApi();
  if (!api || typeof api.set !== 'function') return null;
  try {
    const r = await api.set(factor);
    if (r && r.success) textSizeCache = r.factor;
    return r && r.success ? r.factor : null;
  } catch (_error) {
    return null;
  }
}

let displayId = null;

function readDisplayId() {
  if (displayId) return displayId;
  if (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset) {
    displayId = document.documentElement.dataset.saDisplay || null;
  }
  return displayId;
}

function readDisplayMemory() {
  try {
    return loadDisplayMemory(JSON.parse(localStorage.getItem(DISPLAYS_KEY) || 'null'));
  } catch (_error) {
    return loadDisplayMemory(null);
  }
}

function writeDisplayMemory(m) {
  try {
    localStorage.setItem(DISPLAYS_KEY, JSON.stringify(m));
  } catch (_error) {
    /* a full or disabled store must never break a control */
  }
}

/** Remember the look in force for the display the window is on. */
export function rememberCurrentDisplay() {
  writeDisplayMemory(rememberDisplay(readDisplayMemory(), readDisplayId(), memoryFields(getAppearance(), loadProfile())));
}

/** Write the store → tokens, glass and the a11y source; label the preset; remember. */
function commitCustomChange() {
  const profile = loadProfile();
  const preset = presetOf(getAppearance(), profile);
  const s = saveAppearance({ preset });
  reapply(loadTheme(), profile);
  syncGlassA11y(s);
  setGlassLevel(effectiveGlassLevel(s));
  rememberCurrentDisplay();
  notifyAppearanceChange();
  repaint();
  return s;
}

/** One or more Customizer fields (numScale, numWeight, leading, targets, chartLine, contrast, surfaces, glass). */
export function setCustom(patch) {
  const allowed = {};
  const clean = { ...loadCustom({ ...getAppearance(), ...(patch || {}) }) };
  for (const k of ['numScale', 'numWeight', 'leading', 'targets', 'chartLine']) {
    if (patch && Object.prototype.hasOwnProperty.call(patch, k)) allowed[k] = clean[k];
  }
  if (patch && CONTRAST_MODES.indexOf(patch.contrast) >= 0) allowed.contrast = patch.contrast;
  if (patch && SURFACE_MODES.indexOf(patch.surfaces) >= 0) allowed.surfaces = patch.surfaces;
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'glass')) allowed.glass = clamp01(patch.glass, GLASS_DEFAULT);
  saveAppearance({ ...allowed, preset: 'custom' });
  return commitCustomChange();
}

/* 1.9 D Task 6 (M1): ONE glass control, three choices, Clear · Tinted · Solid,
   drawn by the Customizer's Transparency row and Settings › Appearance ›
   Surfaces alike. Clear writes 0.85 (what the old "Sidebar & toolbar: Clear"
   wrote) and Tinted the Standard detent 0.70. `standard` and `frosted` are
   aliases of Tinted, for any old button, preset or display memory that still
   sends them. */
const GLASS_LEVELS = Object.freeze({ tinted: GLASS_STANDARD, clear: 0.85, standard: GLASS_STANDARD, frosted: GLASS_STANDARD });

/**
 * The one mapping both controls draw from: 'solid' | 'clear' | 'tinted'. It
 * reuses the material's own threshold (chromeTintOf: a stored level ≥ .75 is
 * Clear, everything below is Tinted), so the control and the sidebar never
 * disagree. It only reads: a stored level is never migrated, clamped or
 * rewritten here (an old 0.45 keeps drawing as it does and shows as Tinted).
 */
export function glassChoiceOf(a) { return a && a.surfaces === 'solid' ? 'solid' : chromeTintOf(a && a.glass); }

/** One option click (Customizer sheet or Settings tile) → the right store write, or null. */
export function applyOption(key, value) {
  switch (key) {
    case 'numScale': return setCustom({ numScale: Number(value) });
    case 'numWeight': return setCustom({ numWeight: Number(value) });
    case 'leading': return setCustom({ leading: Number(value) });
    case 'targets': return setCustom({ targets: value });
    case 'chartLine': return setCustom({ chartLine: value });
    case 'contrast': return setCustom({ contrast: value });
    case 'glass':
      if (value === 'solid') return setCustom({ surfaces: 'solid' });
      if (Object.prototype.hasOwnProperty.call(GLASS_LEVELS, value)) return setCustom({ surfaces: 'glass', glass: GLASS_LEVELS[value] });
      return null;
    case 'motion': return setMotion(value);
    default: return null;
  }
}

export function setMotion(id) {
  if (MOTION_PROFILES.indexOf(id) < 0) return getAppearance();
  saveProfile({ ...loadProfile(), motionId: id });
  saveAppearance({ preset: 'custom' });
  return commitCustomChange();
}

export function setPalette(id) {
  if (CHART_PALETTES.indexOf(id) < 0) return getAppearance();
  saveProfile({ ...loadProfile(), chartPalette: id });
  return commitCustomChange();
}

/** Apply stored-shape fields (a preset or a display memory) without touching Text size. */
function applyFields(f) {
  const { motionId, ...fields } = f;
  saveAppearance(fields);
  if (motionId) saveProfile({ ...loadProfile(), motionId });
  commitCustomChange();
}

/** A whole preset: its fields, and its Text size for this display. */
export async function applyPreset(id) {
  const patch = presetAppearancePatch(id);
  if (!patch) return getAppearance();
  saveAppearance(patch);
  saveProfile({ ...loadProfile(), motionId: PRESETS[id].motionId });
  const s = commitCustomChange();
  await setTextSize(PRESETS[id].zoom);
  return s;
}

/** Defaults for everything the Customizer owns, and Text size back to 100%. */
export async function resetCustomizer() {
  resetAppearance();
  commitCustomChange();
  await setTextSize(1);
  return getAppearance();
}

/** What Revert restores. `zoom` is filled in by the caller that can await it. */
export function snapshotAppearance(zoom = null) {
  return {
    appearance: { ...getAppearance(), bdcolors: { ...(getAppearance().bdcolors || {}) } },
    profile: { ...loadProfile() },
    theme: { ...loadTheme() },
    zoom,
  };
}

/** Revert: put the snapshot back (store, profile, theme) and its Text size. */
export async function restoreAppearance(snap) {
  if (!snap || !snap.appearance) return getAppearance();
  store = { ...snap.appearance };
  writeAppearance();
  saveProfile(snap.profile);
  if (snap.theme) saveTheme(snap.theme);
  reapply(loadTheme(), loadProfile());
  syncGlassA11y(getAppearance());
  setGlassLevel(effectiveGlassLevel());
  rememberCurrentDisplay();
  notifyAppearanceChange();
  repaint();
  if (Number.isFinite(snap.zoom)) await setTextSize(snap.zoom);
  return getAppearance();
}

/**
 * The window arrived on another display (main dispatches sa:display-changed).
 * Restore what that display remembers; with no memory, a TV look that was in
 * force goes back to the pre-TV look. Returns true when something was applied.
 */
export function handleDisplayChanged(detail) {
  const id = detail && typeof detail.id === 'string' && /^-?\d{1,20}$/.test(detail.id) ? detail.id : null;
  if (!id) return false;
  const first = displayId === null;
  displayId = id;
  if (detail && Number.isFinite(Number(detail.zoom))) textSizeCache = Number(detail.zoom);
  const current = memoryFields(getAppearance(), loadProfile());
  const target = fieldsForDisplay(readDisplayMemory(), id, current);
  if (!target) {
    if (first) rememberCurrentDisplay();
    return false;
  }
  applyFields(target);
  return true;
}

let displayListening = false;

/** Boot hook: listen for the display event and pick up an id main already set. */
export function initDisplayMemory() {
  if (displayListening || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  displayListening = true;
  window.addEventListener('sa:display-changed', (e) => { handleDisplayChanged(e && e.detail); });
  const boot = readDisplayId();
  if (boot) handleDisplayChanged({ id: boot });
}
