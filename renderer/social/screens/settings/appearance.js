// screens/settings/appearance.js — Settings · Appearance.
//
// OVERNIGHT-SHELL-REDESIGN unit 8 (KICKOFF.md Q30 + §5 — "the headline
// requirement"): Appearance is EXACTLY four controls, in this fixed order:
//   (a) THEME     — light / dark / system            (appearance-set-mode)
//   (b) ACCENT    — the 7-preset grid + the custom hue/chroma sliders folded
//                   into ONE control (theme-set-preset / appearance-set-hue /
//                   appearance-set-chroma)
//   (c) DENSITY   — Comfortable / Compact             (appearance-set-density)
//   (d) MOTION    — Calm / Lively / Instant           (profile-set-motion)
//
// REMOVED (ratified — card styles are superseded by the flat containment
// system; the rest were S8-B2/Phase-5 additions this ruling folds away so
// Appearance reads as one clean surface, not a settings dumping ground):
//   - Card style (Elevated/Outlined/Frosted)  — `appearance-set-card-style`
//   - Skin (Studio Dark/Editorial Light/…)    — `profile-set-skin`,
//     `profile-cycle-skin` (the sidebar-footer skin-cycle affordance this fed
//     was ALREADY dead — unit 1's topbar rewrite deleted `.skin-cycle-btn`
//     from the DOM entirely; verified via 02-shell-topbar.css's own recon
//     comment before removing the handler here)
//   - Mode (Artist/Manager/Campaign)           — `profile-set-mode`
//   - Chart palette (Default/Colorblind/Vivid) — `appearance-set-chart-palette`
//   - Dark-mode variant (Slate ink/True black) — `appearance-set-dark-variant`
//   - Chart draw-in toggle                     — `appearance-toggle-chart-draw-in`
//   - Sidebar collapse toggle                  — `appearance-toggle-nav-collapsed`
//     (this one was ALREADY orphaned before today — app.js's own TASK-1C
//     comment records that unit 1 deleted the sidebar footer chevron that fed
//     the identically-named `toggle-rail` app.js action, leaving THIS
//     independent Settings copy as the only surviving control for a rail that
//     no longer exists to collapse)
// None of the underlying profile/theme fields these controls wrote are
// deleted (profile.js / theme.js are out of this wave's file ownership — see
// appearance-vars.js's header for the identical stance) — a value a user
// persisted before this ruling keeps applying via appearance-vars.js's
// existing fallback chain; there is simply no UI control left to change it.
// OPEN-QUESTION (see this unit's return report): whether Mode (Artist/
// Manager/Campaign) needs a new home now that Appearance no longer carries
// it — it is more than a cosmetic preference (it changes landing route +
// terminology), unlike the other six removed controls.
//
// All four controls call the SAME theme.js / profile.js functions the prior
// surface used (applyTheme / applyProfile), so persistence behavior for the
// controls that SURVIVE is unchanged — only the surface shrank. System theme
// mode follows the OS; the matchMedia('(prefers-color-scheme: dark)') change
// listener that keeps System live is an app-boot concern, unchanged by this
// unit.
import { escapeHtml } from '../../lib.js';
import { section } from '../../components/section-grammar.js';
import { applyTheme, accentVars, THEME_PRESETS } from '../../theme.js';
import { applyProfile, DEFAULT_PROFILE } from '../../profile.js';
import { applyAppearanceVars } from './appearance-vars.js';

function rerender(ctx) {
  if (typeof ctx._rerenderWithLoad === 'function') return ctx._rerenderWithLoad();
  if (typeof ctx._render === 'function') return ctx._render();
  return undefined;
}

// Every control below that mutates ctx.theme OR ctx.profile for a reason
// other than the live accent-drag preview (see _scheduleAccentApply) calls
// this AFTER the mutation — otherwise a later change would silently regress
// density/dark-variant/chart-palette/motion back to their inline-precedence-
// losing defaults (appearance-vars.js's header explains why the inline
// overrides must be re-asserted after every applyTheme() call, not just when
// their own control fires). Chains: theme.js's applyTheme (untouched) →
// profile.js's applyProfile (untouched, dataset attrs + persist) →
// appearance-vars.js's applyAppearanceVars (the inline CSS var fix for the
// axes profile.js/theme.js don't apply live on their own).
function reapplyThemeAndProfile(ctx) {
  applyTheme(ctx.theme);
  applyProfile(ctx.profile || {});
  applyAppearanceVars(ctx.profile || {}, ctx.theme);
}

// ── (a) Theme ────────────────────────────────────────────────────────────
// `hint` is CONTROL-ATTACHED disclosure (unit 8R item D — the ratified
// "disclosure-not-captions" law): it rides on the card's own `title` so the
// fact is available on hover/AT at the control it describes, instead of a
// caption paragraph under the section title. Light/Dark are self-evident and
// carry no hint — only "System" states a fact the label alone doesn't.
const MODES = [
  { id: 'light', name: 'Light' },
  { id: 'dark', name: 'Dark' },
  { id: 'system', name: 'System', hint: 'Follows your device’s light/dark setting.' },
];

function findPreset(id) {
  return THEME_PRESETS.find((p) => p.id === id) || THEME_PRESETS[1];
}

// ── (d) Motion ───────────────────────────────────────────────────────────
// Local option list — deliberately NOT profile.js's own MOTION_DEFS, which
// stays v1-locked to Calm only (that file is out of this wave's ownership;
// see appearance-vars.js's header for the identical CHART_PALETTE_DEFS
// precedent of keeping a wave-owned local list instead of editing
// profile.js). motionId accepts calm|standard|flowing|instant end to end —
// DEFAULT_PROFILE's own comment documents all four, applyProfile() writes
// html[data-motion] for whatever value is passed, and 00-skins.css already
// carries real `[data-motion="standard"]` / `[data-motion="flowing"]` /
// `[data-motion="instant"]` duration
// overrides — only the Settings picker was restricted to one option. This
// unit surfaces the other three (KICKOFF §5's Motion Profile) and closes the
// one live-wiring gap that would otherwise leave
// them dormant: appearance-vars.js's applyAppearanceVars() now also asserts
// the --dur-*/--ease-enter overrides inline (below `motionVars()`'s call
// site), the exact same "inline always wins over the stylesheet" fix already
// shipped for density/dark-variant/chart-palette.
const MOTION_PROFILE_DEFS = [
  { id: 'calm', name: 'Calm', desc: 'Motion confirms, never performs.' },
  { id: 'standard', name: 'Standard', desc: 'The everyday liquid rhythm.' },
  { id: 'flowing', name: 'Flowing', desc: 'More pull, stretch, and absorption.' },
  { id: 'instant', name: 'Instant', desc: 'Minimal animation — immediate response.' },
];

// ── (c) Density ──────────────────────────────────────────────────────────
const DENSITY_DEFS = [
  { id: 'comfortable', name: 'Comfortable', desc: 'Standard spacing.' },
  { id: 'compact', name: 'Compact', desc: 'Tighter spacing — more on screen.' },
];

export function renderSettingsAppearance(state, ctx = {}) {
  const theme = ctx.theme || { mode: 'light', preset: 'indigo', customHue: null, customChroma: null };
  const profile = ctx.profile || DEFAULT_PROFILE;

  // ── (a) Theme ──
  const modeCards = MODES.map((m) => `
    <button class="theme-card ${theme.mode === m.id ? 'on' : ''}" data-action="appearance-set-mode" data-mode="${escapeHtml(m.id)}"${m.hint ? ` title="${escapeHtml(m.hint)}"` : ''}>
      <span class="tc-preview tc-${escapeHtml(m.id)}"><span class="tc-card"></span><span class="tc-bar"></span></span>
      <span class="tc-name">${escapeHtml(m.name)}${theme.mode === m.id ? ' · Active' : ''}</span>
    </button>`).join('');
  const themeSection = section({
    id: 'set-theme',
    title: 'Theme',
    body: `<div class="theme-grid">${modeCards}</div>`,
  });

  // ── (b) Accent — preset grid + custom hue/chroma, ONE control ──
  // A-19: the swatch preview is a PARAMETRIC color — each preset's OWN hue/
  // chroma rendered at a fixed 60% lightness. The 60% L is a deliberate,
  // documented preview constant (NOT a theme token): it gives every preset
  // swatch a uniform mid-lightness so the hue/chroma differences read cleanly
  // side-by-side, independent of the active light/dark mode. It must NOT
  // track --accent (it's showing what you'd switch TO, not the current
  // accent). hue/chroma are numeric data from THEME_PRESETS (theme.js owns
  // them), so injecting them into the oklch string is the same sanctioned
  // numeric-custom-prop posture as the §10.14 avatar --av-h ramp; the only
  // literal is the documented 60% preview lightness.
  const presets = THEME_PRESETS.map((p) => `
    <button class="accent-swatch-btn ${theme.preset === p.id ? 'on' : ''}" data-action="theme-set-preset" data-preset-id="${escapeHtml(p.id)}" title="${escapeHtml(p.name)}" aria-label="${escapeHtml(p.name)} accent">
      <span class="accent-swatch" style="background:oklch(60% ${p.chroma} ${p.hue});"></span>
      <span class="muted sm">${escapeHtml(p.name)}</span>
    </button>`).join('');
  // #18: a "Custom" swatch gives the hue/chroma sliders real selection
  // feedback. It is selected ('on') while a custom accent is active, and its
  // preview shows the ACTUAL custom values. It's an indicator, not a
  // re-selectable preset (theme-set-preset no-ops for 'custom'), and is
  // always in the DOM so the slider handlers can light it up live via a
  // non-destructive class patch (no rerender).
  const isCustom = theme.preset === 'custom';
  const customHuePv = theme.customHue ?? 265;
  const customChromaPv = theme.customChroma ?? 0.14;
  const customSwatch = `
    <button class="accent-swatch-btn ${isCustom ? 'on' : ''}" data-action="theme-set-preset" data-preset-id="custom" title="Custom" aria-label="Custom accent">
      <span class="accent-swatch" style="background:oklch(60% ${customChromaPv} ${customHuePv});"></span>
      <span class="muted sm">Custom</span>
    </button>`;
  const fallback = findPreset(theme.preset);
  const hue = theme.customHue ?? fallback.hue;
  const chroma = theme.customChroma ?? fallback.chroma;
  const accentSection = section({
    id: 'set-accent',
    title: 'Accent',
    body: `
      <div class="accent-grid">${presets}${customSwatch}</div>
      <div class="hue-wrap">
        <input type="range" min="0" max="360" step="1" value="${hue}" class="hue-slider" aria-label="Custom hue" title="Moving this slider switches the accent to Custom." data-action="appearance-set-hue" />
        <div class="hue-track"></div>
      </div>
      <div class="row-flex between set-chroma-row">
        <span class="muted">Chroma</span>
        <input type="range" min="0" max="0.2" step="0.01" value="${chroma}" aria-label="Custom chroma" title="Moving this slider switches the accent to Custom." data-action="appearance-set-chroma" class="chroma-slider" />
      </div>`,
  });

  // ── (c) Density ──
  const densityCards = DENSITY_DEFS.map((d) => `
    <button class="theme-card ${profile.density === d.id ? 'on' : ''}" data-action="appearance-set-density" data-density="${escapeHtml(d.id)}">
      <span class="tc-name">${escapeHtml(d.name)}${profile.density === d.id ? ' · Active' : ''}</span>
      <span class="muted sm">${escapeHtml(d.desc)}</span>
    </button>`).join('');
  const densitySection = section({
    id: 'set-density',
    title: 'Density',
    body: `<div class="theme-grid">${densityCards}</div>`,
  });

  // ── (d) Motion ──
  const motionCards = MOTION_PROFILE_DEFS.map((mo) => `
    <button class="theme-card ${profile.motionId === mo.id ? 'on' : ''}" data-action="profile-set-motion" data-motion-id="${escapeHtml(mo.id)}">
      <span class="tc-name">${escapeHtml(mo.name)}${profile.motionId === mo.id ? ' · Active' : ''}</span>
      <span class="muted sm">${escapeHtml(mo.desc)}</span>
    </button>`).join('');
  const motionSection = section({
    id: 'set-motion',
    title: 'Motion',
    // The reduced-motion precedence is a FACT about what this control can and
    // cannot do, so it belongs in the section's right-aligned mono honesty
    // note (section-grammar's `note` slot) — not a caption sentence under the
    // title. The three cards already carry their own one-line descriptions.
    note: 'Device reduced-motion overrides this',
    body: `<div class="theme-grid">${motionCards}</div>`,
  });

  return themeSection + accentSection + densitySection + motionSection;
}

// #18: rAF throttle for the accent-only apply during a slider DRAG. At most
// one pending frame; later ticks overwrite _pendingAccentTheme so the most-
// recent value is applied once per coalesced frame (instead of all ~40 vars
// per tick).
let _accentRafId = null;
let _pendingAccentTheme = null;
function _scheduleAccentApply(theme) {
  _pendingAccentTheme = theme;
  if (_accentRafId !== null) return;
  const raf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame : (fn) => fn(0);
  _accentRafId = raf(() => {
    _accentRafId = null;
    const t = _pendingAccentTheme;
    _pendingAccentTheme = null;
    if (!t || typeof document === 'undefined') return;
    const root = document.documentElement;
    if (!root || !root.style) return;
    const vars = accentVars(t);
    for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  });
}
// #18: reflect the selected accent in the swatch row WITHOUT a destructive
// rerender (which would reset the in-progress slider / steal focus). Toggles
// the `on` class by data-preset-id so the "Custom" swatch lights up while
// dragging.
function _patchSwatchRow(theme) {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const preset = theme && theme.preset;
  const btns = document.querySelectorAll('.accent-swatch-btn') || [];
  for (const btn of btns) {
    if (btn.dataset && btn.dataset.presetId === preset) { if (btn.classList) btn.classList.add('on'); }
    else if (btn.classList) btn.classList.remove('on');
  }
}

export const appearanceActions = {
  // (a) Theme mode.
  'appearance-set-mode': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const mode = target.dataset.mode;
    if (mode !== 'light' && mode !== 'dark' && mode !== 'system') return;
    ctx.theme = { ...ctx.theme, mode };
    reapplyThemeAndProfile(ctx);
    rerender(ctx);
  },

  // (b) Accent preset. Selecting a preset clears any custom hue/chroma so the
  // preset's values take over.
  'theme-set-preset': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const presetId = target.dataset.presetId;
    if (!presetId) return;
    // The "Custom" swatch is a selection indicator, not a preset — clicking
    // it must NOT clear the active custom hue/chroma (it's already selected).
    if (presetId === 'custom') return;
    ctx.theme = { ...ctx.theme, preset: presetId, customHue: null, customChroma: null };
    reapplyThemeAndProfile(ctx);
    rerender(ctx);
  },

  // (b) Custom hue / chroma sliders. Two-phase (#18):
  //   'input' (each drag tick) — rAF-throttled accent-ONLY apply (4 vars, not
  //     40) + live "Custom" swatch feedback via a non-destructive class
  //     patch. No persist, no rerender (a full render would reset the slider
  //     mid-drag).
  //   'change' (drag end / keyboard commit) — full applyTheme (all vars +
  //     persist) + applyProfile + applyAppearanceVars (so density/motion
  //     survive) + the same swatch patch.
  'appearance-set-hue': (target, ctx, eventType) => {
    const value = Number(target.value);
    if (!Number.isFinite(value)) return;
    ctx.theme = { ...ctx.theme, preset: 'custom', customHue: value };
    if (eventType === 'change') reapplyThemeAndProfile(ctx);
    else _scheduleAccentApply(ctx.theme);
    _patchSwatchRow(ctx.theme);
  },
  'appearance-set-chroma': (target, ctx, eventType) => {
    const value = Number(target.value);
    if (!Number.isFinite(value)) return;
    ctx.theme = { ...ctx.theme, preset: 'custom', customChroma: value };
    if (eventType === 'change') reapplyThemeAndProfile(ctx);
    else _scheduleAccentApply(ctx.theme);
    _patchSwatchRow(ctx.theme);
  },

  // (c) Density — MUST toggle document.documentElement.dataset.density (via
  // profile.js's applyProfile) and persist via the profile; applyAppearanceVars
  // asserts the inline --space-4/5/6 overrides so the whole app re-densifies
  // live (00-skins.css's own html[data-density="compact"] block is otherwise
  // dormant against theme.js's inline writes — see appearance-vars.js).
  'appearance-set-density': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const density = target.dataset.density;
    if (density !== 'comfortable' && density !== 'compact') return;
    ctx.profile = { ...ctx.profile, density };
    applyProfile(ctx.profile);
    applyAppearanceVars(ctx.profile, ctx.theme);
    rerender(ctx);
  },

  // (d) Motion profile — persisted per-user via profile.js's applyProfile
  // (html[data-motion] + localStorage); applyAppearanceVars asserts the
  // inline --dur-*/--ease-enter overrides so Lively/Instant apply live
  // instead of sitting dormant behind theme.js's own inline duration writes.
  'profile-set-motion': (target, ctx, eventType) => {
    if (eventType && eventType !== 'click') return;
    const motionId = target.dataset.motionId;
    if (motionId !== 'calm' && motionId !== 'standard' && motionId !== 'flowing' && motionId !== 'instant') return;
    ctx.profile = { ...ctx.profile, motionId };
    applyProfile(ctx.profile);
    applyAppearanceVars(ctx.profile, ctx.theme);
    rerender(ctx);
  },
};
