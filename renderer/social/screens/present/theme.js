// screens/present/theme.js — Stage Dark / Stage Light, remembered PER OUTPUT
// DISPLAY (DESIGN-1.6 §1.4 Q9, §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28). A TV in a dark room and a projector in a
// lit room want different stages, and the same laptop meets both, so the
// choice is keyed by the display it is shown on: width × height × device pixel
// ratio of `window.screen`. The pill labels the themes "Dark room / Lit room".
// They are NOT app themes and never change the app's Daylight/Dusk/Midnight.
//
// Storage is a per-viewer convenience: every read and write is wrapped, and a
// blocked store simply means the stage opens Dark.

export const STAGE_THEMES = Object.freeze(['dark', 'light']);
export const DEFAULT_STAGE_THEME = 'dark';
const PREFIX = 'sa_present_theme:';

/** displayKey(screenLike, dpr) → "1920x1080@2". */
export function displayKey(scr, dpr) {
  const w = scr && Number.isFinite(Number(scr.width)) ? Math.round(Number(scr.width)) : 0;
  const h = scr && Number.isFinite(Number(scr.height)) ? Math.round(Number(scr.height)) : 0;
  const r = Number.isFinite(Number(dpr)) && Number(dpr) > 0 ? Number(dpr) : 1;
  return `${w}x${h}@${Math.round(r * 100) / 100}`;
}

function _env() {
  return typeof window !== 'undefined' ? window : null;
}

function _currentKey(env = _env()) {
  if (!env) return displayKey(null, 1);
  return displayKey(env.screen, env.devicePixelRatio);
}

/** loadStageTheme() → 'dark' | 'light' for the display the app is on. */
export function loadStageTheme(env = _env()) {
  try {
    const store = env && env.localStorage;
    const v = store ? store.getItem(PREFIX + _currentKey(env)) : null;
    return STAGE_THEMES.includes(v) ? v : DEFAULT_STAGE_THEME;
  } catch (_) {
    return DEFAULT_STAGE_THEME;
  }
}

/** saveStageTheme(theme) — remembers it for this display only. */
export function saveStageTheme(theme, env = _env()) {
  if (!STAGE_THEMES.includes(theme)) return false;
  try {
    const store = env && env.localStorage;
    if (!store) return false;
    store.setItem(PREFIX + _currentKey(env), theme);
    return true;
  } catch (_) {
    return false;
  }
}
