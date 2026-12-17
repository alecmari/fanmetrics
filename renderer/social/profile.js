// profile.js — the Skin × Mode × Motion profile system (BUILD-PLAN-FABLE.md
// Phase 5; spec: docs/handoffs/PROFILE-SYSTEM-SPEC.md; decisions:
// docs/handoffs/PROFILES-AND-DECISIONS.md).
//
// Three orthogonal, user-selectable axes layered on top of the existing
// oklch-token system:
//   - SKIN   (look): studio-dark (default) · editorial-light · data-terminal
//   - MODE   (perspective): artist (default) · manager · campaign
//   - MOTION (personality): calm · standard (default) · flowing · instant · reduced
//
// The five motion settings are surfaced in Settings. Backdrop motion remains
// a separate axis and is intentionally not represented by this preference.
//
// Persistence: a single global localStorage key `sa_profile`, alongside (not
// merged with) the existing `sa_theme` (accent/mode/cardStyle stay orthogonal
// — see theme.js). Same tolerant merge-over-defaults pattern as loadTheme().
//
// Scope: GLOBAL (one profile for the whole app, not per-artist) — see
// PROFILES-AND-DECISIONS.md §8.1.

const PROFILE_KEY = 'sa_profile';

// 1.6 B4: 'reduced' (the Customizer's Motion › Reduced) keeps fades and drops
// travel — html[data-motion="reduced"] in 00-skins.css.
export const MOTION_IDS = Object.freeze(['calm', 'standard', 'flowing', 'instant', 'reduced']);

// `lively` was the shipped name for the livelier liquid recipe. Keep reading
// it forever, but canonicalize it at the persistence boundary so a profile
// cannot oscillate between legacy and current names. DESIGN-1.6 §3.1
// (2026-09-25, w1ai-b): a stored `lively` migrates to FLOWING, the profile
// that now carries the most motion (tests/opt-w1a-u17-lively-migration.test.js
// proves no saved value falls through).
export function normalizeMotionId(value) {
  if (value === 'lively') return 'flowing';
  return MOTION_IDS.includes(value) ? value : DEFAULT_PROFILE.motionId;
}

export const DEFAULT_PROFILE = {
  skinId: 'studio-dark',    // 'studio-dark' | 'editorial-light' | 'data-terminal'
  modeId: 'artist',         // 'artist' | 'manager' | 'campaign'
  density: 'comfortable',   // 'comfortable' | 'compact' (deferred — plumbed only)
  chartStyle: 'line',       // 'line' | 'bar' | 'area' (deferred — plumbed only)
  motionId: 'standard',     // 'calm' | 'standard' | 'flowing' | 'instant' | 'reduced'
  // motion: MOTION-SPEC D4 / LAWS-AUDIT B10 (override-later) — the chart
  // draw-in owner toggle. Default FALSE ships the current byte-identical
  // "no draw-in" behavior; flipping it on lets a chart-island call site
  // (W-MOTION M5, components/chart-island.js) emit data-chart-anim="draw"
  // instead of "off". SEAM ONLY here: no Settings Appearance control reads
  // or writes this yet (that UI is S8's job — Settings Appearance section).
  // A future S8 unit wires a `data-action="appearance-toggle-chart-draw-in"`
  // (or similar) handler that does
  // `ctx.profile = { ...ctx.profile, motion: { ...ctx.profile.motion,
  // chartDrawIn: !ctx.profile.motion.chartDrawIn } }` then applyProfile +
  // rerender, following the exact profile-set-* pattern already in
  // screens/settings/appearance.js. Until then this is owner-flippable only
  // by hand-editing DEFAULT_PROFILE or the persisted `sa_profile` localStorage
  // value — never flipped silently by any code path.
  motion: { chartDrawIn: false },
  // S8-NAV-COLLAPSE-SPEC.md D5 — the nav-rail collapse/expand preference.
  // Same one-level-nested-object seam as `motion` above: a persisted profile
  // missing `ui` entirely (or carrying a partial `ui: {}`) must merge to this
  // default rather than dropping the flag — see loadProfile()'s own
  // parsedUi merge below, mirroring parsedMotion's exact pattern.
  ui: { navCollapsed: false },
};

function canonicalProfile(profile) {
  const source = (profile && typeof profile === 'object' && !Array.isArray(profile))
    ? profile
    : {};
  const parsedMotion = (source.motion && typeof source.motion === 'object' && !Array.isArray(source.motion))
    ? source.motion
    : {};
  const parsedUi = (source.ui && typeof source.ui === 'object' && !Array.isArray(source.ui))
    ? source.ui
    : {};
  return {
    ...DEFAULT_PROFILE,
    ...source,
    motionId: normalizeMotionId(source.motionId),
    motion: { ...DEFAULT_PROFILE.motion, ...parsedMotion },
    ui: { ...DEFAULT_PROFILE.ui, ...parsedUi },
  };
}

// ── Load / save ──────────────────────────────────────────────────────────────
// Defensive parse: any corrupt/missing/non-object localStorage value falls
// back to the full default profile, mirroring loadTheme()'s tolerant pattern
// (theme.js). A partial or extra-keyed stored object is merged OVER the
// defaults so an older/partial persisted profile never crashes render.
export function loadProfile() {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return { ...DEFAULT_PROFILE };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_PROFILE };
    }
    // `motion` is the one nested object on the profile (MOTION-SPEC D4's
    // chartDrawIn seam) — a shallow `{...DEFAULT_PROFILE, ...parsed}` would
    // let a persisted `motion: {}` (or a future partial shape) silently drop
    // chartDrawIn entirely instead of falling back to its default, so it gets
    // its own one-level merge-over-defaults, same tolerant spirit as the rest
    // of this function.
    const parsedMotion = (parsed.motion && typeof parsed.motion === 'object' && !Array.isArray(parsed.motion))
      ? parsed.motion
      : {};
    // S8-NAV-COLLAPSE-SPEC.md D5 — same one-level merge-over-defaults `motion`
    // gets, so a persisted profile missing `ui` (or carrying a partial
    // `ui: {}`) never silently drops navCollapsed back to an undefined read.
    const parsedUi = (parsed.ui && typeof parsed.ui === 'object' && !Array.isArray(parsed.ui))
      ? parsed.ui
      : {};
    return canonicalProfile({ ...parsed, motion: parsedMotion, ui: parsedUi });
  } catch (_error) {
    return { ...DEFAULT_PROFILE };
  }
}

// A294 FIX (owner defect D3) — `modeId: 'campaign'` MUST NEVER REACH DISK.
//
// Campaign mode is a transient, in-memory override app.js applies for the life
// of a campaign (`_applyCampaignModeOverride`) and reverts byte-for-byte when
// it ends; it is not user-selectable (MODE_DEFS excludes it from the picker),
// so a persisted 'campaign' can only ever be an accident. It WAS one: while a
// campaign was active, any Settings → Appearance control routed through
// `reapplyThemeAndProfile(ctx)` → `applyProfile(ctx.profile)` → here, with
// ctx.profile === state.profile (the overridden object). The write stuck
// forever — ending the campaign only rewrites memory — and it is what pinned
// the app's landing route to Music (A293).
//
// The guard lives at the CHOKEPOINT rather than at any one caller: every path
// to disk goes through this function, so no future caller can re-open the
// hole. The on-disk modeId is preserved (the user's real Artist/Manager
// choice), not defaulted away.
export function saveProfile(profile) {
  try {
    let toStore = canonicalProfile(profile);
    if (toStore.modeId === 'campaign') {
      let priorModeId = 'artist';
      try {
        const raw = localStorage.getItem(PROFILE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          && typeof parsed.modeId === 'string' && parsed.modeId !== 'campaign') {
          priorModeId = parsed.modeId;
        }
      } catch (_readError) { /* corrupt/absent → DEFAULT_PROFILE's 'artist' */ }
      toStore = { ...toStore, modeId: priorModeId };
    }
    localStorage.setItem(PROFILE_KEY, JSON.stringify(toStore));
  } catch (_error) {
    // Ignore local storage write failures so profile changes remain non-blocking.
  }
}

// ── applyProfile ─────────────────────────────────────────────────────────────
// Sets the data attributes the 00-skins.css override blocks + the v1 Calm
// motion (no-op — Calm ships the current static durations already written by
// themeVars()/applyTheme(), per R5) key on. chartStyle/modeId are render-time
// concerns (read by views via ctx.profile), not html attributes — no view
// branches on chartStyle in v1 (plumbed, not surfaced). Persists via
// saveProfile() so callers don't need a second explicit save.
export function applyProfile(profile) {
  const canonical = canonicalProfile(profile);
  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    root.dataset.skin = canonical.skinId;
    root.dataset.density = canonical.density;
    root.dataset.motion = canonical.motionId;
    // S8-NAV-COLLAPSE-SPEC.md D1/D5 — `data-rail` on <html> (never a class on
    // `.sidebar`, which is rebuilt every render and so cannot animate a
    // before/after transition; see the shell CSS's `html[data-rail="collapsed"]
    // .app` rule). Called BEFORE the first render() (app.js's boot sequence),
    // so a collapsed preference paints collapsed on the FIRST frame with zero
    // 220px→56px flash — the same first-paint precedent applyTheme() already
    // established for data-mode.
    root.dataset.rail = canonical.ui.navCollapsed ? 'collapsed' : 'expanded';
  }
  saveProfile(canonical);
}

// ── MODE_CONFIGS ─────────────────────────────────────────────────────────────
// Pure JS config per mode: landingRoute (only consulted on fresh boot — see
// app.js's !_booted guard), dashboardWidgets (deferred — plumbed only, no
// dashboard/view.js branching in v1 scope), navGroupEmphasis (the NAV_ITEMS
// section label that gets the accent underline in Manager mode), terminology
// (consumed via t() below), emptyStatePolicy (deferred — plumbed only).
export const MODE_CONFIGS = {
  artist: {
    // S4-U2 (THE HOME SWAP): Today replaces Dashboard as the artist-mode home.
    landingRoute: 'today',
    dashboardWidgets: ['reach', 'topPosts', 'trends', 'audience', 'calendar'],
    navGroupEmphasis: 'Social',
    terminology: { roster: 'Artists', workspace: 'Workspace', manage: 'Manage' },
    emptyStatePolicy: 'onboard',
  },
  manager: {
    landingRoute: 'roster',
    // dashboardWidgets is deferred/plumbed-only (no dashboard/view.js branches
    // read it in v1 scope — see the MODE_CONFIGS header comment); 'releases'/
    // 'playlisting' are left as historical widget-id prose, unaffected by the
    // S5-M4 Music swap (Music is a route, not a widget id).
    dashboardWidgets: ['reach', 'trends', 'releases', 'playlisting'],
    navGroupEmphasis: 'Streaming',
    terminology: { roster: 'Roster', workspace: 'Agency', manage: 'Clients' },
    emptyStatePolicy: 'empty',
  },
  // Campaign mode: MODE_CONFIGS entry plumbed per owner scope ("Campaign mode
  // ships with the campaign feature") — no Settings picker surfaces it in v1.
  campaign: {
    // S5-M4: 'playlisting' retired as its own route — Music (with the
    // Pitching pill as the campaign-relevant landing section) replaces it.
    // app.js's landing-route guard block seeds musicSection='pitching'
    // alongside this redirect (see that block's own S5-M4 comment).
    landingRoute: 'music',
    dashboardWidgets: ['reach', 'playlisting', 'audience'],
    navGroupEmphasis: 'Streaming',
    terminology: { roster: 'Campaigns', workspace: 'Campaign Hub', manage: 'Artists' },
    emptyStatePolicy: 'empty',
  },
};

// ── t(key, profile) — terminology helper ────────────────────────────────────
// Falls back to the artist-mode term (then the raw key) so an absent/invalid
// modeId, or a mode whose terminology map is missing a key, never renders
// "undefined" in the UI.
export function t(key, profile) {
  const mode = profile?.modeId || 'artist';
  const cfg = MODE_CONFIGS[mode] || MODE_CONFIGS.artist;
  return cfg.terminology?.[key] ?? MODE_CONFIGS.artist.terminology[key] ?? key;
}

// ── v1 surfaced options (Settings pickers show ONLY these) ──────────────────
// Editorial Light / Data Terminal are plumbed (CSS variable blocks exist and
// html[data-skin] works via the sidebar dev/test path) but intentionally
// excluded from SKIN_DEFS so the Settings picker never surfaces them in v1.
export const SKIN_DEFS = [
  { id: 'studio-dark', name: 'Studio Dark' },
];

export const MODE_DEFS = [
  { id: 'artist', name: 'Artist', desc: 'One artist’s own reach, releases, and content.' },
  { id: 'manager', name: 'Manager', desc: 'All artists at a glance, then drill in.' },
];

export const MOTION_DEFS = [
  { id: 'calm', name: 'Calm', desc: 'Motion confirms, never performs.' },
  { id: 'standard', name: 'Standard', desc: 'The everyday liquid rhythm.' },
  { id: 'flowing', name: 'Flowing', desc: 'More pull, stretch, and absorption.' },
  { id: 'instant', name: 'Instant', desc: 'Minimal animation — immediate response.' },
];

// All skin ids that exist in CSS (plumbed), for the sidebar-footer skin-cycle
// (a dev/power-user affordance that can reach the deferred skins even though
// the Settings picker only shows Studio Dark in v1).
export const ALL_SKIN_IDS = ['studio-dark', 'editorial-light', 'data-terminal'];
