// icons.js — the app's one icon set (1.9 Plan B, Task 15; PLAN-1.9 §5.5,
// ruling R77). Every icon is drawn on a 16-unit grid with a 1.6 stroke and
// round caps and joins (the mockup's `.ic`, mockups/1.9/design-direction.html).
// Each drawing came one of three ways (ICON_ORIGINS): taken from the mockup's
// <symbol> list where it draws the same idea ('mockup'); scaled from the old
// 24-unit drawing by 2/3 and rounded to two decimals ('scaled'); or redrawn
// by hand, simpler, on half-pixel positions where the scaled one touched or
// filled in at the heavier line ('redrawn'). docs/v5-redesign/ICON-AUDIT-2026-11.md
// lists every <svg> under renderer/social against this set.
import { escapeHtml } from './lib.js';

const PATHS = {
  // 2026-09-27 optimize-16: the toolbar's Questions button — a thought bubble with a small spark.
  'question-bubble': '<rect x="3.5" y="1.5" width="11" height="8.5" rx="4.25"/><path d="M3 11.9h.01M1.7 14.3h.01"/><path d="M9 3.6c.2 1.2.7 1.7 1.9 1.9-1.2.2-1.7.7-1.9 1.9-.2-1.2-.7-1.7-1.9-1.9 1.2-.2 1.7-.7 1.9-1.9z" fill="currentColor" stroke="none"/>',
  dashboard: '<rect x="2.5" y="2.5" width="4.5" height="6" rx="1.2"/><rect x="9" y="2.5" width="4.5" height="3.5" rx="1.2"/><rect x="9" y="8" width="4.5" height="5.5" rx="1.2"/><rect x="2.5" y="10.5" width="4.5" height="3" rx="1.2"/>',
  users: '<circle cx="6" cy="5.5" r="2.2"/><path d="M2 13c.4-2.4 2-3.5 4-3.5s3.6 1.1 4 3.5M10.5 3.7a2.2 2.2 0 010 3.8M12 10c1.2.5 1.8 1.5 2 3"/>',
  calendar: '<rect x="2.5" y="3.5" width="11" height="10" rx="2"/><path d="M2.5 6.5h11M5.5 2v2.5M10.5 2v2.5"/>',
  refresh: '<path d="M2 8a6 6 0 0 1 10.33-4.2L14 5.33M14 2v3.33h-3.33M14 8a6 6 0 0 1-10.33 4.2L2 10.67M2 14v-3.33h3.33"/>',
  'bar-chart': '<path d="M4 13.33V6.67M8 13.33V2.67M12 13.33v-5.33"/>',
  shield: '<path d="M8 1.33L13.33 4V8.67C13.33 11.33 10.93 13.67 8 14.67C5.07 13.67 2.67 11.33 2.67 8.67V4Z"/><path d="M6 8L7.33 9.33L10 6.67"/>',
  settings: '<circle cx="8" cy="8" r="2"/><path d="M8 2v1.8M8 12.2V14M2 8h1.8M12.2 8H14M3.8 3.8l1.2 1.2M11 11l1.2 1.2M3.8 12.2L5 11M11 5l1.2-1.2"/>',
  plus: '<path d="M8 3.33v9.33M3.33 8h9.33"/>',
  bell: '<path d="M4 5.33a4 4 0 0 1 8 0c0 4.67 2 5.33 2 5.33H2s2-.67 2-5.33"/><path d="M6.67 14h2.67"/>',
  search: '<circle cx="7" cy="7" r="4"/><path d="M10.2 10.2L13 13"/>',
  download: '<path d="M8 2.67v8M4 6.67l4 4 4-4M2.67 13.33h10.67"/>',
  moon: '<path d="M14 8.53A6 6 0 1 1 7.47 2 4.67 4.67 0 0 0 14 8.53z"/>',
  sun: '<circle cx="8" cy="8" r="2.5"/><path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.05 1.05M11.55 11.55l1.05 1.05M3.4 12.6l1.05-1.05M11.55 4.45l1.05-1.05"/>',
  'chevron-right': '<path d="M6.5 4.5L10 8l-3.5 3.5"/>',
  'chevron-left': '<path d="M9.5 4.5L6 8l3.5 3.5"/>',
  'chevron-down': '<path d="M4.5 6.5L8 10l3.5-3.5"/>',
  // Fix-loop A (2026-09-24 optimize-16): the macOS sidebar glyph — a window
  // with its left panel ruled off. The top-bar toggle used chevron-left, which
  // read as a third Back button beside back/forward.
  sidebar: '<rect x="2" y="3" width="12" height="10" rx="2"/><path d="M6.5 3v10"/>',
  inbox: '<polyline points="14.67 8 10.67 8 9.33 10 6.67 10 5.33 8 1.33 8"/><path d="M3.63 3.41L1.33 8v4a1.33 1.33 0 0 0 1.33 1.33h10.67a1.33 1.33 0 0 0 1.33-1.33v-4l-2.3-4.59A1.33 1.33 0 0 0 11.17 2.67H4.83a1.33 1.33 0 0 0-1.19 .74z"/>',
  list: '<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01"/>',
  clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  'external-link': '<path d="M12 8.67v4a1.33 1.33 0 0 1-1.33 1.33H3.33a1.33 1.33 0 0 1-1.33-1.33V5.33a1.33 1.33 0 0 1 1.33-1.33h4"/><polyline points="10 2 14 2 14 6"/><line x1="6.67" y1="9.33" x2="14" y2="2"/>',
  user: '<path d="M13.33 14v-1.33a2.67 2.67 0 0 0-2.67-2.67H5.33a2.67 2.67 0 0 0-2.67 2.67v1.33"/><circle cx="8" cy="4.67" r="2.67"/>',
  'alert-triangle': '<path d="M6.86 2.57L1.21 12a1.33 1.33 0 0 0 1.14 2h11.29a1.33 1.33 0 0 0 1.14-2L9.14 2.57a1.33 1.33 0 0 0-2.28 0z"/><path d="M8 6v2.67"/><path d="M8 11.33h.01"/>',
  sparkles: '<path d="M8 2L6.33 6.33 2 8l4.33 1.67L8 14l1.67-4.33L14 8l-4.33-1.67L8 2z"/><path d="M3.33 2v2"/><path d="M2.33 3h2"/>',
  close: '<path d="M5 5l6 6M11 5l-6 6"/>',
  palette: '<path d="M8 2a6 6 0 100 12c.8 0 1.2-.5 1.2-1.1 0-.7-.6-1-.6-1.6 0-.6.5-1.1 1.1-1.1h1.8A2.5 2.5 0 0014 7.7C14 4.6 11.3 2 8 2z"/><path d="M5 8h.01M6.5 5h.01M9.5 5h.01"/>',
  key: '<circle cx="5.33" cy="10" r="2.67"/><path d="M7.23 8.1 12.67 2.67"/><path d="M12 3.33l2 2"/><path d="M10 5.33l2 2"/>',
  check: '<path d="M3.5 8.5l3 3 6-7"/>',
  'message-square': '<path d="M14 10a1.33 1.33 0 0 1-1.33 1.33H4.67l-2.67 2.67V3.33a1.33 1.33 0 0 1 1.33-1.33h9.33a1.33 1.33 0 0 1 1.33 1.33z"/>',
  eye: '<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  film: '<rect x="2.5" y="2.5" width="11" height="11" rx="1.5"/><path d="M5.5 2.5v11M10.5 2.5v11M2.5 8h11"/>',
  zap: '<path d="M8.67 1.33 2 9.33h6l-.67 5.33 6.67-8h-6l.67-5.33z"/>',
  play: '<path d="M5.5 3.8v8.4L12 8z"/>',
  'list-tree': '<path d="M2 3.33h4.67M2 8h3.33M2 12.67h4.67M9.33 3.33v9.33M9.33 3.33l4 0M9.33 12.67l4 0M9.33 8l2.67 0"/>',
  disc: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="1.5"/>',
  monitor: '<rect x="2" y="2.67" width="12" height="8" rx="1.33"/><path d="M5.33 13.33h5.33M8 10.67v2.67"/>',
  trash: '<path d="M2.5 4.5h11M6 4.5V3a1 1 0 011-1h2a1 1 0 011 1v1.5M4 4.5l.6 8.6a1 1 0 001 .9h4.8a1 1 0 001-.9L12 4.5"/>',
  stop: '<rect x="3.33" y="3.33" width="9.33" height="9.33" rx="1"/>',
  copy: '<rect x="6" y="6" width="8" height="8" rx="1.5"/><path d="M10 6V3.5A1.5 1.5 0 008.5 2h-5A1.5 1.5 0 002 3.5v5A1.5 1.5 0 003.5 10H6"/>',
  'trending-up': '<polyline points="2 11.33 6 7.33 8.67 10 14 4.67"/><polyline points="9.33 4.67 14 4.67 14 9.33"/>',
  // ── 3.5 additions (mockup glyphs) — monochrome stroke contract ──
  heart: '<path d="M13.89 3.07a3.67 3.67 0 0 0-5.19 0L8 3.78l-.71-.71a3.67 3.67 0 1 0-5.19 5.19L8 14.15l5.89-5.89a3.67 3.67 0 0 0 0-5.19z"/>',
  info: '<circle cx="8" cy="8" r="5.5"/><path d="M8 7.5v3M8 5.3v.2"/>',
  upload: '<path d="M14 10v2.67a1.33 1.33 0 0 1-1.33 1.33H3.33a1.33 1.33 0 0 1-1.33-1.33v-2.67"/><path d="M11.33 5.33l-3.33-3.33-3.33 3.33"/><path d="M8 2v8"/>',
  bolt: '<path d="M8.67 1.33 2 9.33h6l-.67 5.33 6.67-8h-6l.67-5.33z"/>',
  piano: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6 8.5v5M10 8.5v5M4.5 2.5v6h3v-6M8.5 2.5v6h3v-6"/>',
  note: '<path d="M6 12V3.33l8-1.33v8.67"/><circle cx="4" cy="12" r="2"/><circle cx="12" cy="10.67" r="2"/>',
  link: '<path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 013.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 014.5 9l1-1"/>',
  send: '<path d="M14 2L7 9M14 2L9.5 14 7 9 2 6.5z"/>',
  file: '<path d="M9.33 1.33H4a1.33 1.33 0 0 0-1.33 1.33v10.67a1.33 1.33 0 0 0 1.33 1.33h8a1.33 1.33 0 0 0 1.33-1.33V5.33z"/><polyline points="9.33 1.33 9.33 5.33 13.33 5.33"/>',
  grid: '<rect x="2" y="2" width="4.67" height="4.67" rx=".67"/><rect x="9.33" y="2" width="4.67" height="4.67" rx=".67"/><rect x="9.33" y="9.33" width="4.67" height="4.67" rx=".67"/><rect x="2" y="9.33" width="4.67" height="4.67" rx=".67"/>',
  back: '<line x1="12.67" y1="8" x2="3.33" y2="8"/><polyline points="8 12.67 3.33 8 8 3.33"/>',
  'arrow-left': '<line x1="12.67" y1="8" x2="3.33" y2="8"/><polyline points="8 12.67 3.33 8 8 3.33"/>',
  'arrow-up': '<path d="M8 12.67V3.33M4 7.33l4-4 4 4"/>',
  report: '<path d="M4 2.5h5.5L12 5v8.5H4zM6 8h4M6 10.5h4"/>',
  // Twitch glyph — the speech-bubble silhouette with two "screen" bars, drawn as
  // monochrome strokes to match the icon() stroke contract (no fills).
  twitch: '<path d="M3.33 2.67h10v6l-2.67 2.67h-2l-2 2H5.33v-2H3.33z"/><path d="M7.33 5.67v2.33M10 5.67v2.33"/>',
  // AUDIT appendix: missing icons
  pencil: '<path d="M11.33 2a1.9 1.89 0 1 1 2.67 2.67L5 13.67 1.33 14.67l1-3.67Z"/><path d="m10 3.33 2.67 2.67"/>',
  headphones: '<path d="M2 12v-4a6 6 0 0 1 12 0v4"/><path d="M14 12.67a1.33 1.33 0 0 1-1.33 1.33h-.67a1.33 1.33 0 0 1-1.33-1.33v-2a1.33 1.33 0 0 1 1.33-1.33h2z"/><path d="M2 12.67a1.33 1.33 0 0 0 1.33 1.33h.67a1.33 1.33 0 0 0 1.33-1.33v-2a1.33 1.33 0 0 0-1.33-1.33H2z"/>',
  'trending-down': '<polyline points="2 4.67 6 8.67 8.67 6 14 11.33"/><polyline points="9.33 11.33 14 11.33 14 6.67"/>',
  filter: '<path d="M2 2.5h12L9.5 8.2v4.3l-3 1.5V8.2z"/>',
  'chevron-up': '<path d="M4.5 9.5L8 6l3.5 3.5"/>',
  'arrow-right': '<path d="M3.33 8h9.33M8 3.33l4.67 4.67-4.67 4.67"/>',
  'arrow-down': '<path d="M8 3.33v9.33M4 8.67l4 4 4-4"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c1.7 1.8 2.5 3.8 2.5 6S9.7 12.2 8 14C6.3 12.2 5.5 10.2 5.5 8S6.3 3.8 8 2z"/>',
  mic: '<rect x="6" y="1.5" width="4" height="7.5" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 009 0M8 12v2.5M5.5 14.5h5"/>',
  x: '<path d="M5 5l6 6M11 5l-6 6"/>',
  // Compare — two opposing arrows / arrows-diff glyph (cross-post comparison screen)
  compare: '<path d="M3.33 5.33h9.33M3.33 5.33l2.67-2.67M3.33 5.33l2.67 2.67M12.67 10.67H3.33M12.67 10.67l-2.67-2.67M12.67 10.67l-2.67 2.67"/>',
  // W-INT-4 — pin (COMPARE verb's affordance glyph, [data-pin]/`c` key). A
  // simple thumbtack silhouette, distinct from `compare`'s arrows glyph (that
  // one marks the Explore cohort-compare SCREEN; this one marks the pin
  // AFFORDANCE on any pinnable entity per INTERACTION-SPEC §2 V3).
  pin: '<path d="M9.5 2.5l4 4-2 .5-2 2-.5 3-2-2-3.5 3.5M7 10L4.5 7.5l3-.5 2-2z"/>',
};

/** Every name in the set, in source order. */
export const ICON_NAMES = Object.freeze(Object.keys(PATHS));

/** How each drawing came to the 16 grid: 'mockup' | 'scaled' | 'redrawn'. */
export const ICON_ORIGINS = Object.freeze({'question-bubble': 'redrawn', 'dashboard': 'mockup', 'users': 'mockup', 'calendar': 'mockup', 'refresh': 'scaled', 'bar-chart': 'scaled', 'shield': 'scaled', 'settings': 'mockup', 'plus': 'scaled', 'bell': 'scaled', 'search': 'mockup', 'download': 'scaled', 'moon': 'scaled', 'sun': 'redrawn', 'chevron-right': 'mockup', 'chevron-left': 'mockup', 'chevron-down': 'mockup', 'sidebar': 'redrawn', 'inbox': 'scaled', 'list': 'redrawn', 'clock': 'redrawn', 'external-link': 'scaled', 'user': 'scaled', 'alert-triangle': 'scaled', 'sparkles': 'scaled', 'close': 'mockup', 'palette': 'redrawn', 'key': 'scaled', 'check': 'mockup', 'message-square': 'scaled', 'eye': 'redrawn', 'film': 'redrawn', 'zap': 'scaled', 'play': 'mockup', 'list-tree': 'scaled', 'disc': 'mockup', 'monitor': 'scaled', 'trash': 'redrawn', 'stop': 'scaled', 'copy': 'redrawn', 'trending-up': 'scaled', 'heart': 'scaled', 'info': 'mockup', 'upload': 'scaled', 'bolt': 'scaled', 'piano': 'redrawn', 'note': 'scaled', 'link': 'mockup', 'send': 'redrawn', 'file': 'scaled', 'grid': 'scaled', 'back': 'scaled', 'arrow-left': 'scaled', 'arrow-up': 'scaled', 'report': 'mockup', 'twitch': 'scaled', 'pencil': 'scaled', 'headphones': 'scaled', 'trending-down': 'scaled', 'filter': 'redrawn', 'chevron-up': 'redrawn', 'arrow-right': 'scaled', 'arrow-down': 'scaled', 'globe': 'redrawn', 'mic': 'redrawn', 'x': 'mockup', 'compare': 'scaled', 'pin': 'mockup'});

/** The grid and line every icon is drawn on. */
export const ICON_GRID = Object.freeze({ viewBox: '0 0 16 16', strokeWidth: '1.6', linecap: 'round', linejoin: 'round' });

export function icon(name, { size = 16, className = '' } = {}) {
  const path = PATHS[name];
  if (!path) return '';
  const cls = className ? ` class="${escapeHtml(className)}"` : '';
  return `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"${cls} aria-hidden="true">${path}</svg>`;
}
