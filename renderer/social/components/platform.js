// components/platform.js — platform BRAND visuals (color, dot, SVG glyph).
//
// BRAND hex values are still the sanctioned exception to the "no hardcoded
// hex" rule — they are fixed brand identities, not themeable surface colors —
// but as of unit 10 (U10-08) they are no longer AUTHORED here. This module
// renders them; `../platform-palette.js` owns them, alongside the platform's
// `--pf-*` chart-paint token and its identity hue, so a platform's color facts
// live in exactly one record instead of three files. The only literal colors
// left in this file are the `#fff` (and brand-color counter) INK inside the SVG
// marks themselves — ink on top of a brand fill, not a platform identity.
//
// Do NOT confuse `platformBrandGlyph` (brand SVG mark) with lib.js
// `platformGlyph` (the monogram initials chip) — both exist on purpose, with
// different names, for different surfaces.
import { escapeHtml, getPlatformMeta, basePlatform, platformGlyph } from '../lib.js';
import {
  PLATFORM_IDENTITY,
  platformBrandHex,
  pfColorVar,
  pfDash,
  pfShape,
} from '../platform-palette.js';

// ── Glyph sizing convention (I11) ───────────────────────────────────────────
// One shared scale so the SAME platform reads at a consistent size across
// screens, and so a heading glyph is never smaller than an account-row glyph.
// Pass these to platformBrandGlyph(platform, GLYPH.account) instead of an ad-hoc
// literal. Current roles:
//   heading (32) — a prominent status surface (Scrapers row / activity panel)
//   account (28) — an account's identity in a list/grid row (Posts, Personas)
//   group   (20) — a platform GROUP sub-header above its accounts (Scrapers band)
//   chip    (22) — compact monogram contexts (Import staging, session grid)
// Inline platform DOTS next to text stay small (~8–11px) by design and are not
// part of this scale.
//
// DEFERRED FEATURE (see NEEDS-WIRING.md): these are generic brand marks. Real
// per-account PROFILE AVATARS (the account's actual picture, captured by the
// scraper and exposed via the read models) are a planned future addition; when
// that lands, avatars replace the brand glyph at the SAME role sizes below.
export const GLYPH = Object.freeze({ heading: 32, account: 28, group: 20, chip: 22 });

// Instagram's official gradient stops (Camera glyph / dot fill) and TikTok's
// dual-tone brand colors (cyan + magenta) — read from the palette, which owns
// them alongside every other brand fact for those two platforms. The solid
// TikTok color used for flat fills is the cyan; the glyph offsets both for the
// signature glitch look.
const INSTAGRAM_GRADIENT = PLATFORM_IDENTITY.instagram.brandGradient;
const TIKTOK_CYAN = PLATFORM_IDENTITY.tiktok.brandDual.cyan;
const TIKTOK_PINK = PLATFORM_IDENTITY.tiktok.brandDual.pink;

// Solid representative BRAND color for a platform (glyphs, dots, the brand-mark
// fill). Falls back to the identity hue when a platform has no registered brand
// hex — in practice only custom/unknown platform keys, since every key in
// PLATFORM_IDENTITY carries one.
//
// This is the IDENTITY channel. For the PAINT channel (chart series, split
// bars, group bands — contrast-tuned per theme and carrying a dash + mark shape
// so color is never the only signal) use platformPaintVar()/platformPaintDash()
// below, which resolve the `--pf-*` tokens from styles/06-platform-hues.css.
export function platformColor(platform) {
  const hex = platformBrandHex(platform);
  if (hex) return hex;
  const meta = getPlatformMeta(platform);
  return `oklch(64% 0.16 ${meta.hue})`;
}

// ── PAINT channel accessors (styles/06-platform-hues.css) ───────────────────
// Thin re-exports so a caller that already imports this module for platform
// visuals does not need a second import to reach the canonical chart paint.
// `platformPaintVar(p, fallback)` returns `var(--pf-<token>[, fallback])`, or
// the fallback when the platform has no token (never a fabricated token).
export function platformPaintVar(platform, fallback = '') {
  return pfColorVar(platform, fallback);
}

// The platform's canonical dash pattern, or null when it has no token or its
// token is a solid line. Charts use this instead of inventing their own dash.
export function platformPaintDash(platform) {
  return pfDash(platform);
}

// The platform's canonical mark shape, or null.
export function platformPaintShape(platform) {
  return pfShape(platform);
}

// Solid colored circle. Instagram renders the brand gradient instead of a flat
// fill. `size` is the diameter in px.
export function platformDot(platform, size = 12) {
  const base = basePlatform(platform);
  const dim = `width:${size}px;height:${size}px;border-radius:50%;display:inline-block;flex-shrink:0;`;
  if (base === 'instagram') {
    const stops = INSTAGRAM_GRADIENT.join(', ');
    return `<span class="platform-dot" style="${dim}background:linear-gradient(135deg, ${stops});" aria-hidden="true"></span>`;
  }
  return `<span class="platform-dot" style="${dim}background:${platformColor(platform)};" aria-hidden="true"></span>`;
}

// Brand SVG marks. Each path set is drawn inside a 24×24 viewBox. Kept as solid
// `fill` marks (not the monochrome stroke contract icons.js follows) because
// these are brand identities. Instagram + TikTok carry their multi-color
// treatment via inline gradients/offsets; the rest are single brand color.
//
// BRAND_PATHS: primary streaming/social platforms. Checked by BOTH
// platformBrandGlyph AND platformMark — adding an entry here causes platformMark
// to return the brand SVG instead of the monogram chip.
//
// PITCH_BRAND_PATHS: pitch/sync-extension platforms (Groover, SubmitHub, Daily
// Playlists). Checked ONLY by platformBrandGlyph — platformMark deliberately
// continues to return monogram chips for these (GR/SH/DP) so the Sync table's
// identity-tile law is preserved. The playlisting submissions table (which calls
// platformBrandGlyph directly) gets the polished brand mark.
const BRAND_PATHS = {
  spotify: (c) => `<circle cx="12" cy="12" r="11" fill="${c}"/><path d="M17.6 16.4a.7.7 0 0 1-.96.23c-2.64-1.6-5.96-1.97-9.88-1.08a.7.7 0 1 1-.3-1.36c4.28-.98 7.96-.55 10.9 1.25.33.2.43.64.24.96zm1.47-3.27a.87.87 0 0 1-1.2.29c-3.02-1.86-7.62-2.4-11.2-1.31a.87.87 0 1 1-.5-1.67c4.08-1.24 9.16-.64 12.62 1.49.41.25.54.79.28 1.2zm.13-3.4C15.7 7.58 9.9 7.39 6.43 8.44a1.04 1.04 0 1 1-.6-2C9.8 5.23 16.2 5.45 20.3 7.88a1.04 1.04 0 0 1-1.07 1.78z" fill="#fff"/>`,
  youtube: (c) => `<rect x="2" y="5" width="20" height="14" rx="4" fill="${c}"/><path d="M10 8.5l6 3.5-6 3.5z" fill="#fff"/>`,
  // YouTube Music: red disc with a white ring + play triangle (the app mark),
  // visually distinct from YouTube's rounded-rectangle glyph above.
  youtubemusic: (c) => `<circle cx="12" cy="12" r="11" fill="${c}"/><circle cx="12" cy="12" r="6.4" fill="none" stroke="#fff" stroke-width="1.5"/><path d="M10.4 9.1l4.2 2.9-4.2 2.9z" fill="#fff"/>`,
  facebook: (c) => `<path d="M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.78-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.78l-.44 2.89h-2.34v6.99A10 10 0 0 0 22 12z" fill="${c}"/>`,
  applemusic: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/><path d="M16 6.5l-6 1.3v6.4a2.2 2.2 0 1 0 1.2 1.96V10l3.6-.78v3.3a2.2 2.2 0 1 0 1.2 1.96V6.5z" fill="#fff"/>`,
  apple: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/><path d="M16 6.5l-6 1.3v6.4a2.2 2.2 0 1 0 1.2 1.96V10l3.6-.78v3.3a2.2 2.2 0 1 0 1.2 1.96V6.5z" fill="#fff"/>`,
  soundcloud: (c) => `<path d="M3 14v3h1v-3H3zm2-1v4h1v-4H5zm2-1v5h1v-5H7zm2-2v7h1V10H9zm2 7h7.5a3.5 3.5 0 0 0 .4-6.98A5 5 0 0 0 11 9v8z" fill="${c}"/>`,
  twitter: (c) => `<path d="M17.5 3h3l-6.56 7.5L21.7 21h-6.04l-4.73-6.18L5.5 21h-3l7.02-8.02L2.6 3h6.2l4.27 5.65L17.5 3zm-1.05 16h1.66L7.62 4.7H5.84L16.45 19z" fill="${c}"/>`,
  bluesky: (c) => `<path d="M6 4c2.4 1.8 5 5.4 6 7.4 1-2 3.6-5.6 6-7.4 1.7-1.3 4.5-2.3 4.5 1 0 .66-.38 5.6-.6 6.4-.78 2.8-3.62 3.5-6.16 3.06 4.44.76 5.57 3.27 3.13 5.78-4.63 4.76-6.66-1.2-7.18-2.73-.1-.28-.14-.41-.14-.3 0-.11-.04.02-.14.3-.52 1.53-2.55 7.49-7.18 2.73-2.44-2.51-1.31-5.02 3.13-5.78-2.54.44-5.38-.26-6.16-3.06C1.38 10.6 1 5.66 1 5c0-3.3 2.8-2.3 4.5-1H6z" fill="${c}"/>`,
  twitch: (c) => `<path d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z" fill="${c}"/>`,
  // Pandora: brand-blue rounded square with a white "P" (the counter is punched
  // back to the brand color).
  pandora: (c) => `<rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="${c}"/><path d="M8 6h4.4a3.8 3.8 0 0 1 0 7.6H10.3V18H8V6z" fill="#fff"/><path d="M10.3 8.1v3.4h2.1a1.7 1.7 0 0 0 0-3.4z" fill="${c}"/>`,
  // Amazon Music: teal rounded square with a white note + the Amazon "smile".
  amazon: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/><path d="M15 6.2l-5 1.2v6.0a2 2 0 1 0 1.1 1.78V9.1l3.9-.93v2.7a2 2 0 1 0 1.1 1.78V6.2z" fill="#fff"/><path d="M7.4 17.4c2.6 1.5 6.6 1.5 9.2 0" fill="none" stroke="#fff" stroke-width="1.1" stroke-linecap="round"/>`,
};

// Pitch platform brand marks — coral-red Groover "G" disc, SubmitHub paper-plane,
// Daily Playlists playlist-stack with note dot. Polished branded monogram badges
// (rounded square + distinctive letterform/icon) — faithful in spirit, guaranteed
// not garbled. These are intentionally NOT in BRAND_PATHS (see comment above).
//
// Approach per platform:
//   groover       — branded monogram: coral-red rounded square + white "G" with
//                   a punched circular counter (vinyl/disc motif). The real Groover
//                   mark is a proprietary wordmark; this badge reads "official" and
//                   is never a broken path blob.
//   submithub     — faithful icon: slate-blue rounded square + white paper-plane
//                   (the send/submit concept that defines SubmitHub's visual
//                   identity). Recognizable without reproducing the exact proprietary
//                   wordmark.
//   dailyplaylists — faithful icon: teal rounded square + three white playlist lines
//                   (stacked bars, the universal playlist/list motif) with a
//                   quarter-note dot on the first line, evoking the "music playlist"
//                   concept central to the service name.
const PITCH_BRAND_PATHS = {
  // Groover: coral-red rounded square + white "G" with circular vinyl-counter.
  // The counter is punched with the brand color to give depth (same technique as
  // the Pandora "P" entry above).
  groover: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/>`
    + `<path d="M17 12h-4v2h2.1a3 3 0 1 1 0-4H17a5 5 0 1 0 0 2z" fill="#fff"/>`,
  // SubmitHub: slate-blue rounded square + white paper plane (send/submit motif).
  // The plane nose points upper-right; the tail folds back lower-left.
  submithub: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/>`
    + `<path d="M5 5l14 7-14 7V5zm0 0v5l7 2-7-7zm0 14v-5l7-2-7 7z" fill="#fff"/>`,
  // Daily Playlists: teal rounded square + three stacked playlist bars with a
  // quarter-note dot on the top bar (music-playlist visual language).
  dailyplaylists: (c) => `<rect x="2" y="2" width="20" height="20" rx="5" fill="${c}"/>`
    + `<rect x="7" y="7.5" width="10" height="2" rx="1" fill="#fff"/>`
    + `<rect x="7" y="11" width="10" height="2" rx="1" fill="#fff"/>`
    + `<rect x="7" y="14.5" width="10" height="2" rx="1" fill="#fff"/>`
    + `<circle cx="19" cy="8.5" r="1.5" fill="#fff"/>`,
};

// Instagram + TikTok carry their brand treatment INLINE in platformBrandGlyph
// (gradient / offset notes) rather than as BRAND_PATHS entries. That is a real
// implementation detail with a real consequence, so it gets a predicate rather
// than being re-derived by each caller.
//
// PX-empty-22 — `platformMark` used to gate on `BRAND_PATHS[base]` directly,
// i.e. it asked the wrong table about its own capability: Instagram and TikTok
// have brand marks but no BRAND_PATHS key, so platformMark fell through to the
// letter tile for exactly the two platforms whose real logos exist. The visible
// result was TWO ICON VOCABULARIES INSIDE ONE COMPONENT — Today's Briefing grid
// drew Facebook, Spotify, X and YouTube as official logos beside a pink "IG"
// tile and a teal "TT" tile, while the Audience matrix (which calls
// platformBrandGlyph) drew real IG and TikTok logos for the same accounts.
// The stale claim that "no current platformMark surface renders them" is what
// let it survive: briefing.js has called platformMark since the Today build.
//
// Deliberately EXCLUDED: PITCH_BRAND_PATHS (groover / submithub /
// dailyplaylists). platformMark returning GR/SH/DP monogram chips for those is a
// recorded decision — the Sync table's identity-tile law, see the BRAND_PATHS
// header comment above — not an accident of the guard. Widening the predicate to
// cover them would change that surface, which is a ruling, not a bug fix.
const INLINE_BRAND_MARKS = new Set(['instagram', 'tiktok']);

// hasBrandMark(platform) — does platformBrandGlyph have a real logo for this
// platform, or would it fall back to a dot? The single source of that answer, so
// platformMark and platformBrandGlyph can never disagree about it again.
export function hasBrandMark(platform) {
  const base = basePlatform(platform);
  return !!BRAND_PATHS[base] || INLINE_BRAND_MARKS.has(base);
}

// 1.7 U0 (plan D27): the Instagram gradient lives in its OWN document. A
// gradient `id` inside inline SVG is document-wide: with a fixed `ig-grad` id,
// every copy paints from the FIRST element carrying it, and when that first
// copy sits in a hidden node (a closed sheet, an off-screen frame) every later
// visible copy paints blank. The rounded-square gradient is therefore an
// `<image>` of a tiny data-URI SVG — its id is scoped to that image, so any
// number of copies coexist, and the markup stays deterministic (same input,
// same HTML: platformMark and platformBrandGlyph still agree byte for byte).
// CSP already allows `img-src data:` (renderer/index.html).
const _IG_TILE_HREF = (() => {
  const stops = INSTAGRAM_GRADIENT
    .map((c, i) => `<stop offset='${Math.round((i / (INSTAGRAM_GRADIENT.length - 1)) * 100)}%' stop-color='${c}'/>`)
    .join('');
  const inner = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'>"
    + `<defs><linearGradient id='g' x1='0' y1='1' x2='1' y2='0'>${stops}</linearGradient></defs>`
    + "<rect x='2' y='2' width='20' height='20' rx='6' fill='url(#g)'/></svg>";
  return `data:image/svg+xml,${encodeURIComponent(inner)}`;
})();

export function platformBrandGlyph(platform, size = 18) {
  const base = basePlatform(platform);
  const meta = getPlatformMeta(platform);
  const svgOpen = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="${escapeHtml(meta.name)}">`;

  if (base === 'instagram') {
    return `${svgOpen}<image href="${_IG_TILE_HREF}" x="0" y="0" width="24" height="24"/>`
      + '<circle cx="12" cy="12" r="4.2" fill="none" stroke="#fff" stroke-width="1.8"/>'
      + '<circle cx="17.2" cy="6.8" r="1.2" fill="#fff"/></svg>';
  }

  if (base === 'tiktok') {
    // Two offset note glyphs (cyan + pink) plus the foreground note in the text
    // colour (2026-09-27: was #fff, invisible on light surfaces).
    const note = (dx, dy, c) => `<path transform="translate(${dx} ${dy})" d="M14 4c.3 1.7 1.4 3.1 3 3.6V10c-1.1 0-2.2-.34-3.1-.94v4.8a4.3 4.3 0 1 1-3.7-4.26v2.45a1.9 1.9 0 1 0 1.3 1.81V4H14z" fill="${c}"/>`;
    return `${svgOpen}${note(0.7, 0.7, TIKTOK_PINK)}${note(-0.7, -0.7, TIKTOK_CYAN)}${note(0, 0, 'currentColor')}</svg>`;
  }

  const builder = BRAND_PATHS[base] || PITCH_BRAND_PATHS[base];
  if (!builder) {
    // No registered brand mark — fall back to a solid dot of the brand color
    // so callers always get a visible glyph.
    return platformDot(platform, size);
  }
  return `${svgOpen}${builder(platformColor(platform))}</svg>`;
}

// Identity tile for table/list rows: the real brand SVG when one is registered,
// otherwise the lib.js monogram-initials chip (the sanctioned identity tile for
// platforms without a brand mark — groover/submithub/dailyplaylists read as
// GR/SH/DP via getPlatformMeta, never a bare dot).
//
// Deliberately does NOT change platformBrandGlyph's own dot fallback (the
// playlisting legends rely on it).
//
// PX-empty-22: the guard is `hasBrandMark`, not `BRAND_PATHS[base]`. See that
// predicate's comment above for the defect this closes and for why the pitch
// platforms are still monogram chips here.
export function platformMark(platform, size) {
  return hasBrandMark(platform)
    ? platformBrandGlyph(platform, size)
    : platformGlyph(platform, size);
}
