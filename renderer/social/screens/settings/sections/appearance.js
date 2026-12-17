// screens/settings/sections/appearance.js — the Appearance controls.
//
// 1.6 SETTINGS IA (DESIGN-1.6 §5.9, 2026-09-25 optimize-16 w1a). What used to
// be its own section ("Appearance": three panels) is now two parts:
//
//   · General › Appearance — theme as four REAL mini-window tiles, the ten
//     accent presets, Surfaces (Clear · Tinted · Solid, the one glass
//     control; the old "Sidebar & toolbar" row is gone, 1.9 D Task 6),
//     "Increase contrast in this app", Density, Liveliness (with its one-line
//     description), Chart colours, Reset.
//   · Advanced › Materials — Grain, the accent hue and strength sliders, and
//     the retired controls.
//
// Background and Animated backgrounds are removed from Settings: the ambient
// substrate replaces the background field (§2.3), so neither control has
// anything left to choose. Their stored values are untouched.
//
// ── DEVICE-LOCAL, NEVER SYNCED ─────────────────────────────────────────────
// Every value here lives in `localStorage` on this Mac (`sa_theme`,
// `sa_profile`, `sa_appearance`). There is no IPC call in this file.
//
// ── IT DELEGATES BEHAVIOUR, NOT MARKUP ─────────────────────────────────────
// `components/appearance-panel.js` owns the store, the defaults, the clamps and
// every write. This file renders the Settings row grammar and routes every
// control back into `handleAppearanceAction()` — one store, one set of clamps,
// one implementation of every write; two presentations of it. The `ap-*`
// verbs are route-scoped to `settings` because this surface's dataset contract
// is the row chassis's (`data-value` / `data-key`) while the overlay's is its
// own (`data-v`).
//
// ── ID NAMESPACE (audit F-12) ──────────────────────────────────────────────
// Every element id here is `apset-…`; the overlay's are `apov-…`. The preview
// painters select on role attributes (`data-ap-out` / `data-ap-ctl`), so a
// drag previews on BOTH surfaces instead of the wrong one.

import { escapeHtml, sentenceCap } from '../../../lib.js';
import { registerRouteActions } from '../../../core/events.js';
import { loadTheme, THEME_CHOICES, themeChoiceOf } from '../../../theme.js';
import { loadProfile } from '../../../profile.js';
import {
  CHROMA_SLIDER_MAX, RAIL_OTHER, RAIL_PURPLE, ok, seedOf,
} from '../../../components/accent-engine.js';
import { getGrain } from '../../../components/backdrop.js';
import { CHROME_CLEAR_FLOOR } from '../../../components/glass.js';
import { glassPilotEnabled, glassPilotState, setGlassPilot } from '../../../components/glass-pilot.js';
import { TEXT_SIZE_CHOICES, PRESETS, presetOf } from '../../../components/appearance-model.js';
import {
  AP_SURFACES,
  cachedTextSize,
  refreshTextSize,
  RETIRED_CONTROLS,
  RETIRED_FOOTER,
  RETIRED_FOOTER_NOTE,
  RETIRED_TOGGLE_LABEL,
  apId,
  currentAccentSeed,
  getAppearance,
  glassChoiceOf,
  handleAppearanceAction,
  onAppearanceChange,
} from '../../../components/appearance-panel.js';
import {
  row, panel, disc, btn, seg, tog, SCOPE_MAC,
} from '../row.js';
import { CHART_PALETTE_DEFS, chartPaletteOf } from '../appearance-vars.js';
import { LIVELINESS_STOPS, livelinessControl, stopIndexFor } from '../../../components/kit/liveliness.js';

// §5.9 order: the everyday choice, then Vivid, then Colour-blind safe. The
// ids (and CHART_PALETTE_DEFS' own order, pinned by its suite) are unchanged.
const CHART_PALETTE_ORDER = Object.freeze(['default', 'vivid', 'colorblind']);

const ST = AP_SURFACES.settings;

/**
 * The "Sidebar & toolbar" row is gone (1.9 D Task 6): the Surfaces tiles
 * (Clear · Tinted · Solid) carry the choice and write these same levels
 * through `cz-set`. These names and the `ap-transparency` handler stay
 * exported for any old caller.
 * Was "Sidebar & toolbar: Tinted | Clear" (DESIGN-1.6 §2.4). The control writes
 * the SAME stored material level the old Translucency slider wrote, at one of
 * two detents, so the glass engine reads one value either way:
 *   Tinted = the Standard detent (0.70, the ruled default);
 *   Clear  = 0.85.
 * MIGRATION (§2.4): a stored level ≥ .75 reads as Clear, anything below as
 * Tinted — so a value set on the old slider lands on the nearer honest choice
 * without rewriting the store.
 */
export const TRANSPARENCY_TINTED = 0.70;
export const TRANSPARENCY_CLEAR = 0.85;
// One threshold: glass.js reads the same level to paint the chrome
// (html[data-chrome-tint], 96-glass.css §2.4 block), so the control and the
// material can never disagree about which choice is in force.
export const TRANSPARENCY_CLEAR_FLOOR = CHROME_CLEAR_FLOOR;

export function transparencyChoiceOf(glass) {
  const n = Number(glass);
  return Number.isFinite(n) && n >= TRANSPARENCY_CLEAR_FLOOR ? 'clear' : 'tinted';
}

/**
 * Dark is read off the LIVE DOCUMENT, not re-derived from the store:
 * `data-mode` is what theme.js writes on every apply, so it already knows how
 * `system` resolved on this Mac right now.
 */
function isDarkNow() {
  if (typeof document !== 'undefined' && document.documentElement) {
    const m = document.documentElement.dataset ? document.documentElement.dataset.mode : null;
    if (m === 'dark') return true;
    if (m === 'light') return false;
  }
  return loadTheme().mode === 'dark';
}

/* ── THEME: four real mini-windows ─────────────────────────────────────────
   Each tile draws a miniature of the app in that theme — sidebar strip,
   toolbar capsule, a content card and the accent dot — from that theme's OWN
   surface ladder (the `--mw-*` preview tokens in 20-settings.css mirror the
   ladder in 00-base.css; tests/opt-w1a-u12-settings-ia.test.js locks the pair).
   The group is a radiogroup with ONE tab stop (roving tabindex: the chosen
   tile is 0, the rest -1). The arrows move the choice and Home/End jump to
   the ends — screens/settings/handlers.js `onSettingsKeydown`, one delegated
   keydown bound at the document (fix round 2026-09-25). Return/Space choose
   natively. core/roving-tabindex.js is NOT borrowed: its members must be
   chart-inspect targets. */

function miniWindow(mode) {
  return `<span class="sn-mw" data-mw="${escapeHtml(mode)}" aria-hidden="true">`
    + '<span class="sn-mw-sb"><i></i><i></i><i></i></span>'
    + '<span class="sn-mw-main">'
    + '<span class="sn-mw-bar"></span>'
    + '<span class="sn-mw-card"><span class="sn-mw-dot"></span><i></i><i></i></span>'
    + '</span></span>';
}

function themeTiles(current) {
  const anyOn = THEME_CHOICES.some((c) => c.id === current);
  const tiles = THEME_CHOICES.map((c, i) => {
    const on = c.id === current;
    const stop = on || (!anyOn && i === 0);
    const art = c.id === 'system'
      ? `<span class="sn-mw-split" aria-hidden="true">${miniWindow('light')}${miniWindow('dark')}</span>`
      : miniWindow(c.id);
    return `<button class="sn-tile${on ? ' sn-on' : ''}" type="button" role="radio"`
      + ` aria-checked="${on ? 'true' : 'false'}" tabindex="${stop ? '0' : '-1'}"`
      + ` data-action="ap-theme" data-value="${escapeHtml(c.id)}">`
      + art
      + `<span class="sn-tile-name">${escapeHtml(c.name)}</span>`
      + '</button>';
  }).join('');
  return `<div class="sn-themes" role="radiogroup" aria-label="Theme">${tiles}</div>`;
}

/**
 * The accent presets — all ten, one row. Each swatch paints itself with the
 * SAME `ok()` the engine paints the app with, at the same lightness, so a
 * swatch cannot show a colour the accent will not become.
 */
function accentSwatches(activeId) {
  const L = isDarkNow() ? 0.60 : 0.545;
  const seeds = RAIL_PURPLE.concat(RAIL_OTHER);
  return '<div class="sn-swatches" role="group" aria-label="Accent colour">'
    + seeds.map((s) => {
      const on = activeId === s.id;
      return `<button class="sn-sw${on ? ' sn-on' : ''}" type="button"`
        + ' data-action="ap-accent"'
        + ` data-value="${escapeHtml(s.id)}"`
        + ` style="background:${escapeHtml(ok(L, Math.min(s.c, 0.175), s.h))}"`
        + ` title="${escapeHtml(s.name)}"`
        + ` aria-label="${escapeHtml(s.name)}" aria-pressed="${on ? 'true' : 'false'}"></button>`;
    }).join('')
    + '</div>';
}

const MOTION_HELP = 'How much things move, from Instant (none) to Flowing (the most). Fades only keeps fades and nothing slides. Reduce Motion on this Mac always wins.';

/* ── SURFACES: three glass tiles over a colour field ────────────────────────
   Clear · Tinted · Solid (1.9 D Task 6), the one glass control. Which tile is
   chosen comes from glassChoiceOf (components/appearance-panel.js), the same
   mapping the Customizer draws from. The third value is the tile picture's
   plate alpha (--a), the Daylight sidebar plate of that choice, not the stored
   level. The click goes through the Customizer's own action (cz-set, key
   "glass"), i.e. the same store write the sheet makes. */
function surfaceTiles(current) {
  const defs = [['clear', 'Clear', 0.52], ['tinted', 'Tinted', 0.74], ['solid', 'Solid', 1]];
  const tiles = defs.map(([id, name, a]) => {
    const on = id === current;
    return `<button class="apm-gt${on ? ' is-on' : ''}" type="button" role="radio" aria-checked="${on ? 'true' : 'false'}" tabindex="${on ? '0' : '-1'}"`
      + ` data-action="cz-set" data-key="glass" data-value="${escapeHtml(id)}">`
      + `<span class="apm-gt-art" aria-hidden="true"><i></i><b style="--a:${a}"><em>48,213</em></b></span><span>${escapeHtml(name)}</span></button>`;
  }).join('');
  return `<div class="apm-gts" role="radiogroup" aria-label="Surfaces">${tiles}</div>`;
}

/** Text size: a stepped track (100–175%) with a live sample. The zoom is main's. */
function textSizeTrack(zoom) {
  const steps = TEXT_SIZE_CHOICES.map((v) => {
    const on = v === zoom;
    return `<button class="apm-step${on ? ' is-on' : ''}${v === 1 ? ' is-def' : ''}" type="button" role="radio" aria-checked="${on ? 'true' : 'false'}"`
      + ` aria-label="${escapeHtml(`${Math.round(v * 100)}%`)}" title="${escapeHtml(`${Math.round(v * 100)}%`)}"`
      + ` data-action="cz-text" data-value="${escapeHtml(String(v))}"><i></i></button>`;
  }).join('');
  return '<div class="apm-size"><span class="apm-a1" aria-hidden="true">A</span>'
    + `<div class="apm-track" role="radiogroup" aria-label="Text size">${steps}</div><span class="apm-a2" aria-hidden="true">A</span></div>`;
}

const accentPreview = '<span class="btn primary" aria-hidden="true">Refresh</span>'
  + '<span class="chip on" aria-hidden="true">This week</span>'
  + '<svg viewBox="0 0 90 30" width="90" height="30" aria-hidden="true"><path d="M2 26 L22 20 L40 22 L60 12 L88 4" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round"/></svg>';

const textSample = '<span class="cz-num">48,213</span><span class="apm-pvl">followers · ▲ 1,412</span>';

function arow(label, ctl, pv, sub, id) {
  return `<div class="apm-row"${id ? ` id="${escapeHtml(id)}"` : ''}><div><div class="apm-lt">${escapeHtml(label)}</div>`
    + (sub ? `<div class="apm-ls">${escapeHtml(sub)}</div>` : '') + `</div><div>${ctl}</div>`
    + (pv ? `<div class="apm-pv${pv.cls ? ` ${pv.cls}` : ''}">${pv.html}</div>` : '<div></div>') + '</div>';
}

/**
 * The More… disclosure. The generic `disc` action drives it (data-id →
 * ctx.settingsDisc); the markup is written here only because disc() derives a
 * `snd-` body id and every element id on this surface is `apset-…`.
 */
function moreDisclosure(body, open, summary) {
  const bodyId = apId(ST, 'more-body');
  // The summary sits on the same line as the toggle, INSIDE the card.
  return `<div class="sn-disc sn-disc--card${open ? ' sn-open' : ''}">`
    + `<button class="sn-dhd" type="button" data-action="disc" data-id="ap-more" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${escapeHtml(bodyId)}">`
    + '<span class="sn-dcar" aria-hidden="true"></span>More…'
    + (open ? '' : `<span class="sn-dsum">${summary}</span>`) + '</button>'
    + `<div class="sn-dbody" id="${escapeHtml(bodyId)}"${open ? '' : ' hidden'}>${body}</div></div>`;
}

/** General › Appearance — four rows, each control its own preview, then More. */
export function renderGeneralAppearancePanel(ctx) {
  const theme = loadTheme();
  const profile = loadProfile();
  const s = getAppearance();
  const activeId = (theme.preset && theme.preset !== 'custom') ? theme.preset : null;
  const choice = themeChoiceOf(theme);
  const solid = s.surfaces === 'solid';
  const moreContrast = s.contrast === 'more';
  const zoom = cachedTextSize();
  // The zoom is main's and is read async: a later change repaints this row.
  if (typeof refreshTextSize === 'function') refreshTextSize().catch(() => {});

  const themeRow = arow('Theme', themeTiles(choice), null,
    'System follows this Mac’s Light or Dark appearance: Daylight in Light, Dusk in Dark.', apId(ST, 'row-theme'));
  const accentRow = arow('Accent', accentSwatches(activeId), { html: accentPreview },
    activeId ? seedOf(activeId).name : 'Custom, set in Advanced', apId(ST, 'row-accent'));
  const surfacesRow = arow('Surfaces', surfaceTiles(glassChoiceOf(s)), null,
    'Clear lets more of the colour behind the sidebar and toolbar show through. Tinted keeps the sidebar and toolbar mostly solid. Solid turns the glass off in this app. This Mac’s Reduce Transparency still wins.', apId(ST, 'row-surfaces'));
  const textRow = arow('Text size', textSizeTrack(zoom), { html: textSample, cls: 'apm-pv--size' },
    'This display · ⌘+ ⌘−', apId(ST, 'row-text'));

  const preset = presetOf(s, profile);
  const customizerCard = '<div class="apm-card apm-card--cz">'
    + '<div><div class="apm-lt">Customizer</div><div class="apm-ls">Size, contrast, liveliness and chart lines, with a live preview.</div></div>'
    + '<div class="apm-cz-b">'
    + '<button type="button" class="btn primary" data-action="customizer-open">Open Customizer…</button>'
    + ['easier', 'tv'].map((id) => `<button type="button" class="btn${preset === id ? ' active' : ''}" aria-pressed="${preset === id ? 'true' : 'false'}" data-action="cz-preset" data-value="${id}">${escapeHtml(PRESETS[id].label)}</button>`).join('')
    + '</div></div>';

  const contrastRow = row({
    id: 'ap-contrast',
    label: 'Increase contrast in this app',
    ctl: tog({
      action: 'ap-contrast',
      key: moreContrast ? 'system' : 'more',
      on: moreContrast,
      label: 'Increase contrast in this app',
    }),
    help: 'Keeps text off busy surfaces, like this Mac’s Increase Contrast, without changing other apps.',
  });

  // 2026-10-08 PILOT (components/glass-pilot.js): the sidebar, its selection
  // and the toolbar drawn by the liquid-glass library. Off by default; this
  // Mac only.
  const pilotOn = glassPilotEnabled();
  const pilotState = glassPilotState();
  const glassPilotRow = row({
    id: 'ap-glass-pilot',
    label: 'Liquid Glass (pilot)',
    ctl: tog({
      action: 'ap-glass-pilot',
      on: pilotOn,
      label: 'Liquid Glass (pilot)',
      disabled: solid,
      reason: solid ? 'Surfaces is set to Solid.' : undefined,
    }),
    help: pilotState === 'fallback'
      ? 'This Mac couldn’t draw the pilot glass, so the sidebar and toolbar use the standard glass.'
      : (pilotState === 'paused'
        ? 'Paused while Reduce Transparency, Increase Contrast or solid surfaces are on, so the standard glass is used.'
        : 'Draws the sidebar and toolbar with a new glass engine that bends what sits behind it and moves like liquid.'),
    scope: 'Saved on this Mac only',
  });

  const densityRow = row({
    id: 'ap-density',
    label: 'Density',
    ctl: seg({
      action: 'ap-density',
      ariaLabel: 'Density',
      current: profile.density || 'comfortable',
      options: [
        { value: 'comfortable', label: 'Comfortable' },
        { value: 'compact', label: 'Compact' },
      ],
    }),
    help: 'Compact fits more rows in tables and lists.',
  });

  // Liveliness (the motion setting) is one slider (1.9 Task 9); the row says
  // its name once (R64) and the slider's own label is .sr-only. Its one
  // handler, set-liveliness, is in screens/settings/liveliness.js.
  const motionRow = row({
    id: 'ap-liveliness',
    label: 'Liveliness',
    ctl: livelinessControl(profile.motionId, { id: apId(ST, 'liveliness'), labelHidden: true }),
    help: MOTION_HELP,
  });

  const palette = chartPaletteOf(profile);
  const paletteDef = CHART_PALETTE_DEFS.find((d) => d.id === palette) || CHART_PALETTE_DEFS[0];
  const paletteRow = row({
    id: 'ap-palette',
    label: 'Chart colours',
    ctl: seg({
      action: 'ap-palette',
      ariaLabel: 'Chart colours',
      current: palette,
      options: CHART_PALETTE_ORDER
        .map((id) => CHART_PALETTE_DEFS.find((d) => d.id === id))
        .filter(Boolean)
        .map((d) => ({ value: d.id, label: d.name })),
    }),
    help: `${paletteDef.name}: ${paletteDef.desc} Each service always keeps its own colour${palette === 'colorblind' ? ', re-tuned so services stay apart, and every line also carries a shape' : ''}.`,
  });

  const resetRow = row({
    id: 'ap-reset',
    label: 'Reset appearance',
    ctl: btn({ action: 'ap-reset', tone: 'ghost', label: 'Reset' }),
    help: 'Puts every control on this panel back to its default. Nothing else changes.',
  });

  const open = !!(ctx && ctx.settingsDisc && ctx.settingsDisc['ap-more']);
  const moreBody = customizerCard + '<div class="sn-plate">' + contrastRow + motionRow + densityRow + paletteRow + glassPilotRow + resetRow + '</div>';
  const cap = (v) => { const t = String(v || 'standard'); return sentenceCap(t); };
  const summary = `Contrast: ${moreContrast ? 'More' : 'Standard'} · Liveliness: ${escapeHtml(LIVELINESS_STOPS[stopIndexFor(profile.motionId)].label)} · Chart colours: ${escapeHtml(cap(paletteDef.name))}`;

  return panel({
    id: 'ap-basics',
    labelId: apId(ST, 'basics-h'),
    title: 'Appearance',
    sub: 'How should the app look on this Mac?',
    scope: `${SCOPE_MAC}. Your team sees their own choice.`,
    body: `<div class="apm-plate">${themeRow + accentRow + surfacesRow + textRow}`
      + `${moreDisclosure(moreBody, open, summary)}</div>`,
  });
}

/* ── ADVANCED › MATERIALS ─────────────────────────────────────────────────── */

/** The rows Advanced › Materials draws: grain, the accent sliders, the retired. */
export function renderAdvancedMaterialsRows(ctx) {
  const c = ctx || {};
  const theme = loadTheme();
  const seed = currentAccentSeed();
  const activeId = (theme.preset && theme.preset !== 'custom') ? theme.preset : null;
  const hue = Math.round(seed.h);
  const chromaMax = Math.round(CHROMA_SLIDER_MAX * 1000);
  const chroma = Math.min(Math.round(seed.c * 1000), chromaMax);
  const grainOn = !!getGrain();

  const grainRow = row({
    id: 'ap-grain',
    label: 'Grain',
    ctl: seg({
      action: 'ap-grain',
      ariaLabel: 'Grain',
      current: grainOn ? '1' : '0',
      options: [{ value: '1', label: 'On' }, { value: '0', label: 'Off' }],
    }),
    help: 'A fixed film over the background. It never animates.',
  });

  const hueRow = row({
    id: 'ap-accent-hue',
    label: 'Accent hue',
    valHtml: '<span class="sn-slider">'
      + `<b id="${escapeHtml(apId(ST, 'hue-val'))}" data-ap-out="hue">${escapeHtml(String(hue))}</b>`
      + `<input type="range" class="sn-range" id="${escapeHtml(apId(ST, 'hue'))}" data-action="ap-accent-hue"`
      + ` min="0" max="359" value="${escapeHtml(String(hue))}" aria-label="Accent hue">`
      + '</span>',
    help: activeId
      ? 'Moving this makes the accent custom. Previews as you drag; saved when you let go.'
      : 'Custom accent. Previews as you drag; saved when you let go.',
  });

  const chromaRow = row({
    id: 'ap-accent-chroma',
    label: 'Accent strength',
    valHtml: '<span class="sn-slider">'
      + `<b id="${escapeHtml(apId(ST, 'chroma-val'))}" data-ap-out="chroma">${escapeHtml(seed.c.toFixed(3))}</b>`
      + `<input type="range" class="sn-range" id="${escapeHtml(apId(ST, 'chroma'))}" data-action="ap-accent-chroma"`
      + ` min="0" max="${escapeHtml(String(chromaMax))}" value="${escapeHtml(String(chroma))}"`
      + ' aria-label="Accent strength">'
      + '</span>',
    help: 'Capped where white text on the accent would lose its contrast.',
  });

  const open = !!(c.settingsDisc && c.settingsDisc['ap-retired']);
  const retired = RETIRED_CONTROLS.map((r, i) => row({
    id: `ap-retired-${i}`,
    label: r.label,
    val: r.stored ? 'no control · stored value applies' : 'no control',
    dim: true,
    help: r.note,
  })).join('');
  const retiredRow = disc('ap-retired', RETIRED_TOGGLE_LABEL, retired, open)
    + `<p class="sn-howsum sn-hz" title="${escapeHtml(RETIRED_FOOTER_NOTE)}">${escapeHtml(RETIRED_FOOTER)}</p>`;

  return grainRow + hueRow + chromaRow + retiredRow;
}

/**
 * The appearance part, as other surfaces and tests address it: General's
 * Appearance panel. (Kept under its historical name so the overlay/settings
 * round-trip suites keep one entry point.)
 */
export function renderAppearanceSection(_vm, ctx) {
  // Remembered so a commit made on the OVERLAY sheet can re-render this body
  // even when nothing on this surface was clicked — but only a ctx that can
  // actually repaint (W3 LIVE-QA F-12): a later hookless ctx must not demote
  // a working one.
  if (ctx && typeof ctx._render === 'function') lastCtx = ctx;
  return renderGeneralAppearancePanel(ctx);
}

/* ── THE BRIDGE ───────────────────────────────────────────────────────────── */

let lastCtx = null;
let inBridge = false;

/**
 * Every `ap-*` verb on this surface, routed into the overlay's own switch.
 * `handleAppearanceAction` reads `target.dataset.v` and `target.value`; the
 * row chassis emits `data-value` (seg/btn) or `data-key` (tog), so the bridge
 * hands it a plain shim carrying the fields it reads — never a DOM node.
 *
 * TWO-PHASE CONTINUOUS CONTROLS ARE PRESERVED: `input` previews and returns
 * WITHOUT a re-render (a re-render mid-drag destroys the range under the
 * pointer); `click` and `change` commit and then re-render.
 */
function apBridge(target, ctx, eventType) {
  const ds = (target && target.dataset) ? target.dataset : {};
  let shim = {
    dataset: {
      action: ds.action,
      v: ds.value != null ? ds.value : ds.key,
      i: ds.i,
      h: ds.h,
    },
    value: target ? target.value : undefined,
  };
  // Tinted | Clear is the material level at one of two detents (see above).
  // No row on this surface sends it any more (1.9 D Task 6); kept for old callers.
  if (ds.action === 'ap-transparency') {
    const v = ds.value != null ? ds.value : ds.key;
    if (v !== 'tinted' && v !== 'clear') return;
    const level = v === 'clear' ? TRANSPARENCY_CLEAR : TRANSPARENCY_TINTED;
    shim = { dataset: { action: 'ap-glass' }, value: String(Math.round(level * 100)) };
    eventType = 'change';
  }
  lastCtx = ctx;
  let handled = false;
  inBridge = true;
  try {
    handled = handleAppearanceAction(shim, eventType);
  } finally {
    inBridge = false;
  }
  if (!handled) return;
  if (eventType === 'input') return;
  if (typeof ctx._render === 'function') ctx._render();
}

/**
 * A write made on the overlay sheet re-renders this surface too. Fires on
 * every COMMIT (never a drag preview), and only when the write came from
 * anywhere but this surface's own bridge, which schedules its own re-render.
 */
onAppearanceChange(() => {
  if (inBridge) return;
  if (lastCtx && typeof lastCtx._render === 'function') lastCtx._render();
});

/**
 * commitWithoutSurfaceRender(fn) — run a commit whose caller repaints once
 * itself (the `set-liveliness` handler, B2): the listener above stays quiet
 * for that write, exactly as it does for this surface's own bridge, so one
 * key press is one rebuild on every route.
 */
export function commitWithoutSurfaceRender(fn) {
  const was = inBridge;
  inBridge = true;
  try {
    return fn();
  } finally {
    inBridge = was;
  }
}

/** The verbs this surface emits. Named one by one so a dead verb is visible. */
export const APPEARANCE_SECTION_VERBS = Object.freeze([
  'ap-theme',
  'ap-accent',
  'ap-accent-hue',
  'ap-accent-chroma',
  'ap-density',
  'ap-palette',
  'ap-contrast',
  'ap-surfaces',
  'ap-transparency',
  'ap-grain',
  'ap-reset',
]);

export const appearanceSectionActions = APPEARANCE_SECTION_VERBS.reduce((acc, verb) => {
  acc[verb] = apBridge;
  return acc;
}, {});

registerRouteActions('settings', appearanceSectionActions);

// The pilot switch is not a customizer write, so it bypasses apBridge.
registerRouteActions('settings', {
  'ap-glass-pilot': (_target, ctx) => {
    setGlassPilot(!glassPilotEnabled());
    if (ctx && typeof ctx._render === 'function') ctx._render();
  },
});
