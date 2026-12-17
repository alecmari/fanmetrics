// components/appearance-model.js — the Customizer's data: option ladders, the
// three presets, and the pure mapping from a stored choice to the CSS custom
// properties it writes (1.6 B4; design: .sa-work/mocks/customizer/README.md).
//
// PURE. No DOM, no storage, no IPC: tests exercise every table here directly.
//
// ── WHAT LIVES WHERE ───────────────────────────────────────────────────────
//   sa_appearance   numScale · numWeight · leading · targets · chartLine ·
//                   preset (informational)       + the existing glass/contrast/
//                   surfaces fields (components/appearance-panel.js)
//   sa_profile      motionId ('reduced' is new), chartPalette ('colorblind')
//   electron        Text size (webContents zoom, per display) — NOT a token
//
// Every option set is CLOSED: a stored value outside it snaps to the default
// (`snap`), the same posture CONTRAST_MODES / SURFACE_MODES take.
//
// ── DEFAULT = NO-OP ───────────────────────────────────────────────────────
// `customVars()` returns {} for the defaults; applyAppearanceVars then REMOVES
// every key here, so 01-tokens.css §9 is always the authoritative default and
// the default render is pixel-identical to a build without the Customizer.

export const NUM_SCALES = Object.freeze([1, 1.15, 1.3]);
export const NUM_WEIGHTS = Object.freeze([500, 600, 700]);
export const LEADINGS = Object.freeze([1, 1.15, 1.3]);
export const TARGET_IDS = Object.freeze(['standard', 'large', 'largest']);
export const CHART_LINE_IDS = Object.freeze(['standard', 'thick', 'thickest']);
export const PRESET_IDS = Object.freeze(['standard', 'easier', 'tv']);
/** The preset field also reads 'custom' (any control touched after a preset). */
export const PRESET_FIELD_IDS = Object.freeze([...PRESET_IDS, 'custom']);
/** Text size steps the Customizer offers. NO 200%: see the B7 note in the README. */
export const TEXT_SIZE_CHOICES = Object.freeze([1, 1.1, 1.25, 1.5, 1.75]);
/** px floor per Click targets choice (→ --hit; --hit-x is its growth over 28). */
export const TARGET_PX = Object.freeze({ standard: 28, large: 36, largest: 44 });
/** Chart lines: [stroke px shown on the control, --chart-line-k, --chart-grid-w]. */
export const CHART_LINE_SPEC = Object.freeze({
  standard: Object.freeze({ px: 2.25, k: 1, grid: 1 }),
  thick: Object.freeze({ px: 3, k: 1.333, grid: 1 }),
  thickest: Object.freeze({ px: 4, k: 1.778, grid: 1.5 }),
});

/** Every key customVars() can write, for the remove-what-is-not-set pass. */
export const CUSTOM_VAR_KEYS = Object.freeze([
  '--num-scale', '--fw-num', '--lh-scale', '--hit', '--chart-line-k', '--chart-grid-w',
]);

export const DEFAULT_CUSTOM = Object.freeze({
  numScale: 1,
  numWeight: 500,
  leading: 1,
  targets: 'standard',
  chartLine: 'standard',
  preset: 'standard',
});

/** value → the member of `set` equal to it (numbers by value), else `fallback`. */
export function snap(value, set, fallback) {
  const isNum = typeof fallback === 'number';
  const v = isNum ? Number(value) : value;
  return set.indexOf(v) >= 0 ? v : fallback;
}

/** A raw stored object → the five custom fields + preset, each clamped. */
export function loadCustom(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    numScale: snap(r.numScale, NUM_SCALES, DEFAULT_CUSTOM.numScale),
    numWeight: snap(r.numWeight, NUM_WEIGHTS, DEFAULT_CUSTOM.numWeight),
    leading: snap(r.leading, LEADINGS, DEFAULT_CUSTOM.leading),
    targets: snap(r.targets, TARGET_IDS, DEFAULT_CUSTOM.targets),
    chartLine: snap(r.chartLine, CHART_LINE_IDS, DEFAULT_CUSTOM.chartLine),
    preset: snap(r.preset, PRESET_FIELD_IDS, DEFAULT_CUSTOM.preset),
  };
}

/**
 * The CSS custom properties a choice writes. Only keys that DIFFER from the
 * token default are returned (so an untouched app writes nothing).
 */
export function customVars(custom) {
  const c = loadCustom(custom);
  const out = {};
  if (c.numScale !== DEFAULT_CUSTOM.numScale) out['--num-scale'] = String(c.numScale);
  if (c.numWeight !== DEFAULT_CUSTOM.numWeight) out['--fw-num'] = String(c.numWeight);
  if (c.leading !== DEFAULT_CUSTOM.leading) out['--lh-scale'] = String(c.leading);
  if (c.targets !== DEFAULT_CUSTOM.targets) out['--hit'] = `${TARGET_PX[c.targets]}px`;
  if (c.chartLine !== DEFAULT_CUSTOM.chartLine) {
    const spec = CHART_LINE_SPEC[c.chartLine];
    out['--chart-line-k'] = String(spec.k);
    if (spec.grid !== 1) out['--chart-grid-w'] = `${spec.grid}px`;
  }
  return out;
}

/**
 * THE PRESETS (README §3). `zoom` is the Text size step the preset asks main
 * for on THIS display. `glass` is the stored material level (0–1) and
 * `surfaces` 'solid' is the Solid choice. Colour-blind safe is not here:
 * a preset never changes it.
 */
export const PRESETS = Object.freeze({
  standard: Object.freeze({
    id: 'standard', label: 'Standard', hint: 'The app as designed.',
    numScale: 1, numWeight: 500, leading: 1, contrast: 'system', glass: 0.70, surfaces: 'glass',
    motionId: 'standard', targets: 'standard', chartLine: 'standard', zoom: 1,
  }),
  easier: Object.freeze({
    id: 'easier', label: 'Easier to read', hint: 'Larger text and numbers, stronger contrast, calmer motion.',
    numScale: 1.15, numWeight: 600, leading: 1.15, contrast: 'more', glass: 0.70, surfaces: 'glass',
    motionId: 'reduced', targets: 'large', chartLine: 'thick', zoom: 1.25,
  }),
  tv: Object.freeze({
    id: 'tv', label: 'Presenting on a TV', hint: 'Big, solid and still. Turns on by itself on this display.',
    numScale: 1.3, numWeight: 700, leading: 1.15, contrast: 'more', glass: 0.70, surfaces: 'solid',
    motionId: 'reduced', targets: 'large', chartLine: 'thickest', zoom: 1.5,
  }),
});

/** The appearance-store fields a preset sets (sa_appearance). */
export function presetAppearancePatch(id) {
  const p = PRESETS[id];
  if (!p) return null;
  return {
    numScale: p.numScale,
    numWeight: p.numWeight,
    leading: p.leading,
    contrast: p.contrast,
    glass: p.glass,
    surfaces: p.surfaces,
    targets: p.targets,
    chartLine: p.chartLine,
    preset: p.id,
  };
}

/** Does this store + profile still equal the preset exactly? (else: Custom.) */
export function presetMatches(id, appearance, profile) {
  const p = PRESETS[id];
  if (!p || !appearance) return false;
  const a = loadCustom(appearance);
  return a.numScale === p.numScale && a.numWeight === p.numWeight && a.leading === p.leading
    && a.targets === p.targets && a.chartLine === p.chartLine
    && appearance.contrast === p.contrast && appearance.surfaces === p.surfaces
    && Math.abs(Number(appearance.glass) - p.glass) < 1e-9
    && !!profile && profile.motionId === p.motionId;
}

/** Which preset id the current choices name: a matching preset, else 'custom'. */
export function presetOf(appearance, profile) {
  for (const id of PRESET_IDS) if (presetMatches(id, appearance, profile)) return id;
  return 'custom';
}

// ── per-display memory ─────────────────────────────────────────────────────
// Mirrors electron/app-menu.js textZoomByDisplay: the zoom is remembered per
// display by main; the OTHER preset fields are remembered per display here
// (renderer localStorage `sa_appearance_displays`, device-local like every
// sa_* key). "Presenting on a TV" therefore follows the window onto the TV and
// hands the other display back its own settings.
//
//   { displays: { [displayId]: Fields }, home: Fields | null }
//
// `home` is the last NON-tv state, so a window that leaves the TV for a display
// that has no memory of its own still gets the look it had before the TV.

export const DISPLAYS_KEY = 'sa_appearance_displays';
const DISPLAY_ID_RE = /^-?\d{1,20}$/;
export const DISPLAY_MEMORY_MAX = 32;

/** The fields one display remembers (appearance custom fields + contrast/surface/glass + motion). */
export function memoryFields(appearance, profile) {
  const a = appearance || {};
  const c = loadCustom(a);
  return {
    numScale: c.numScale,
    numWeight: c.numWeight,
    leading: c.leading,
    targets: c.targets,
    chartLine: c.chartLine,
    // Derived, not the informational stored label: a control changed on the
    // Settings panel after a preset must not leave a stale 'tv' behind.
    preset: presetOf(a, profile),
    contrast: a.contrast === 'more' ? 'more' : 'system',
    surfaces: a.surfaces === 'solid' ? 'solid' : 'glass',
    glass: Number.isFinite(Number(a.glass)) ? Math.max(0, Math.min(1, Number(a.glass))) : 0.70,
    motionId: profile && typeof profile.motionId === 'string' ? profile.motionId : 'standard',
  };
}

function cleanFields(f) {
  if (!f || typeof f !== 'object') return null;
  const c = loadCustom(f);
  const motionOk = ['calm', 'standard', 'flowing', 'instant', 'reduced'].indexOf(f.motionId) >= 0;
  return {
    ...c,
    contrast: f.contrast === 'more' ? 'more' : 'system',
    surfaces: f.surfaces === 'solid' ? 'solid' : 'glass',
    glass: Number.isFinite(Number(f.glass)) ? Math.max(0, Math.min(1, Number(f.glass))) : 0.70,
    motionId: motionOk ? f.motionId : 'standard',
  };
}

export function loadDisplayMemory(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const displays = {};
  const src = r.displays && typeof r.displays === 'object' && !Array.isArray(r.displays) ? r.displays : {};
  for (const [k, v] of Object.entries(src)) {
    if (!DISPLAY_ID_RE.test(k)) continue;
    const f = cleanFields(v);
    if (f) displays[k] = f;
  }
  return { displays, home: cleanFields(r.home) };
}

/** Record the current look for `displayId` (and as `home` unless it is the TV preset). */
export function rememberDisplay(memory, displayId, fields) {
  const m = loadDisplayMemory(memory);
  const f = cleanFields(fields);
  if (!f) return m;
  const out = { displays: { ...m.displays }, home: m.home };
  if (DISPLAY_ID_RE.test(String(displayId))) {
    const key = String(displayId);
    delete out.displays[key];
    const keys = Object.keys(out.displays);
    while (keys.length >= DISPLAY_MEMORY_MAX) delete out.displays[keys.shift()];
    out.displays[key] = f;
  }
  if (f.preset !== 'tv') out.home = f;
  return out;
}

/**
 * The fields to apply when the window arrives on `displayId`, or null to leave
 * things as they are. `current` is the fields in force right now.
 *   · the display remembers something → that;
 *   · it remembers nothing and the TV look is in force → `home` (the TV look
 *     must not follow the window to a display where nobody chose it);
 *   · otherwise nothing.
 */
export function fieldsForDisplay(memory, displayId, current) {
  const m = loadDisplayMemory(memory);
  const key = String(displayId);
  if (DISPLAY_ID_RE.test(key) && m.displays[key]) return m.displays[key];
  if (current && current.preset === 'tv' && m.home) return m.home;
  return null;
}
