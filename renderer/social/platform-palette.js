// platform-palette.js — THE platform-identity table (unit 10, U10-08).
//
// ─── WHY THIS FILE EXISTS ────────────────────────────────────────────────────
// Before this module the renderer carried SIX independent, silently-diverging
// answers to "what color is this platform?":
//
//   1. lib.js `PLATFORM_META[<p>].hue`      — raw hue integers, no L/C, no
//                                             light/dark split.
//   2. components/platform.js `BRAND_HEX`   — literal brand hex + a fixed
//                                             `oklch(64% 0.16 <hue>)` fallback.
//   3. components/chart-lines.js
//      `disambiguateSeries()`               — a runtime same-hue collision
//                                             resolver that did not know the
//                                             static `--pf-*-dash`/`-shape`
//                                             tokens existed.
//   4/5/6. THREE byte-identical private `_pfColorVar()` + `PF_TOKEN_KEYS`
//      copies in screens/data/scrapers/view.js, screens/music/catalog-cards.js
//      and screens/music/catalog/view.js, plus a fourth partial copy
//      (`PF_BAR_COLOR`) in screens/explore/compare-view.js — each with its own
//      slightly different alias table.
//
// This module is now the ONE place all six read from. It does not invent any
// value: the paint half is a MIRROR of `styles/06-platform-hues.css`, and
// `tests/platform-palette-single-source.test.js` fails the build if the mirror
// and the stylesheet ever disagree on a single number. The stylesheet stays the
// source of truth for paint; this file is its machine-readable shadow, because
// JS cannot read a CSS custom property without a live document.
//
// ─── THE TWO CHANNELS, AND WHY THEY ARE STILL TWO ────────────────────────────
// A platform has two legitimately different color jobs, and collapsing them
// would be a design regression, not a cleanup:
//
//   IDENTITY  (`brandHex`, `identityHue`) — the brand glyph, the brand dot, the
//     monogram chip. Must look like the real platform. Instagram is magenta,
//     Spotify is that green. This is the documented hex exception.
//   PAINT     (`--pf-<token>` via PLATFORM_PAINT) — chart series, split-bar
//     segments, group-band accents. Must be contrast-safe against BOTH themes,
//     must carry a non-color channel (dash + mark shape) so color is never the
//     only signal, and is deliberately cooled/desaturated for the streaming
//     group so the two platform families read apart at a glance.
//
// They are two COLUMNS of one record here, not two tables in two files. The
// derivation between them is documented per platform below.
//
// OPEN-QUESTION (owner, not a builder's call): `06-platform-hues.css` still
// carries its own INTERIM banner — its hues and the streaming "cool +
// desaturate one step" transform are pending ratification. Until that lands,
// two things are deliberately NOT done here:
//   (a) `identityHue` is NOT collapsed onto `paint.hue`. Doing so would repaint
//       every monogram chip in the app (Posts / Personas / Import staging /
//       session grid) against an unratified table. The per-platform delta is
//       recorded below so the collapse is a one-line change once ratified.
//   (b) Chart series are NOT moved off `brandHex` onto the `--pf-*` paint. That
//       is a whole-app repaint of every line chart and is an owner decision.
//   See the U10-08 report / PROGRESS OPEN-QUESTIONs.

// ─── Identity ───────────────────────────────────────────────────────────────
// Keyed by the platform keys the read models emit. Insertion order is load-
// bearing: lib.js `PLATFORM_META` is derived from this object and some callers
// iterate it, so the order below is the historical PLATFORM_META order.
//
// `identityHue` values are UNCHANGED from the pre-U10-08 lib.js table.
// `pf` names the `--pf-<token>` this platform paints with, or null when
// 06-platform-hues.css has no token for it (an honest gap, never a fabricated
// token — see PF_TOKEN_GAP below).
export const PLATFORM_IDENTITY = {
  instagram: {
    name: 'Instagram', short: 'IG', identityHue: 340, pf: 'instagram',
    // The brand mark is a gradient; `brandHex` is the representative solid
    // (platformDot paints the real gradient from `brandGradient`).
    brandHex: '#E1306C',
    brandGradient: ['#F58529', '#DD2A7B', '#8134AF', '#515BD4'],
    // paint hue 350 vs identity 340 — +10°, contrast tuning only.
  },
  tiktok: {
    name: 'TikTok', short: 'TT', identityHue: 195, pf: 'tiktok',
    brandHex: '#00F2EA',
    // Dual-tone brand mark: the glyph offsets both for the glitch look.
    brandDual: { cyan: '#00F2EA', pink: '#FF0050' },
    // paint hue 195 — identical to identity. The only exact match in the table.
  },
  youtube: {
    name: 'YouTube', short: 'YT', identityHue: 10, pf: 'youtube',
    brandHex: '#FF0000',
    // paint hue 22 vs identity 10 — +12°, pushed off pure red for contrast.
  },
  youtubemusic: {
    name: 'YouTube Music', short: 'YM', identityHue: 5, pf: 'youtubemusic',
    brandHex: '#FF0000',
    // 2026-09-24 optimize-16 (Small L item 2): was PF_TOKEN_GAP (no --pf-*
    // token) — see the token comment below and styles/06-platform-hues.css.
  },
  spotify: {
    name: 'Spotify', short: 'SP', identityHue: 140, pf: 'spotify',
    brandHex: '#1DB954',
    // paint hue 160 vs identity 140 — +20°, the streaming-group cooling.
  },
  twitter: {
    name: 'X', short: 'X', identityHue: 240, pf: 'x',
    // FINDING (U10-08, reported not fixed): this brand hex is achromatic pure
    // black. As a CHART STROKE and as a dark-mode brand glyph fill it is
    // invisible, and `disambiguateSeries()` cannot derive a hue from it so an X
    // series never participates in collision resolution. The `--pf-x` paint
    // token exists precisely to solve this. Repainting X is an owner call.
    brandHex: '#000000',
    // paint hue 285 vs identity 240 — +45°, the largest delta in the table
    // (the paint deliberately sits violet-ward of Facebook's blue).
  },
  soundcloud: {
    name: 'SoundCloud', short: 'SC', identityHue: 30, pf: 'soundcloud',
    brandHex: '#FF5500',
    // paint hue 65 vs identity 30 — +35°, the group's most judgment-call-heavy
    // shift (orange → muted amber/olive), flagged as such by the stylesheet.
  },
  bluesky: { name: 'Bluesky', short: 'BS', identityHue: 220, pf: null, brandHex: '#0085FF' },
  facebook: {
    name: 'Facebook', short: 'FB', identityHue: 215, pf: 'facebook',
    brandHex: '#1877F2',
    // paint hue 258 vs identity 215 — +43°.
  },
  applemusic: {
    name: 'Apple Music', short: 'AM', identityHue: 0, pf: 'apple',
    brandHex: '#FC3C44',
    // paint hue 325 vs identity 0 — the streaming cooling moves Apple out of
    // the red pileup entirely (that pileup is what disambiguateSeries exists
    // to survive while charts still paint from brandHex).
  },
  // Alias: the read models accept a bare `apple` base key alongside
  // `applemusic` (STREAMING_BASES). Same identity, same token.
  apple: { name: 'Apple Music', short: 'AM', identityHue: 0, pf: 'apple', brandHex: '#FC3C44' },
  // 2026-09-24 optimize-16 (Small L item 2): was PF_TOKEN_GAP (no --pf-*
  // token) — see the token comment in styles/06-platform-hues.css.
  twitch: { name: 'Twitch', short: 'TW', identityHue: 270, pf: 'twitch', brandHex: '#9146FF' },
  pandora: {
    name: 'Pandora', short: 'PD', identityHue: 260, pf: 'pandora',
    brandHex: '#3668FF',
    // paint hue 245 vs identity 260 — −15°.
  },
  amazon: {
    name: 'Amazon Music', short: 'AZ', identityHue: 190, pf: 'amazon',
    brandHex: '#25D1DA',
    // paint hue 215 vs identity 190 — +25°.
  },
  // Pitch-service platforms (extension collector PLATFORM_KEY constants).
  // These are not scraped platforms but appear as provenance keys in pitch
  // data, so they carry identity but no chart paint.
  submithub: { name: 'SubmitHub', short: 'SH', identityHue: 280, pf: null, brandHex: '#3D5A80' },
  groover: { name: 'Groover', short: 'GR', identityHue: 160, pf: null, brandHex: '#FF5959' },
  dailyplaylists: { name: 'Daily Playlists', short: 'DP', identityHue: 200, pf: null, brandHex: '#00B4A6' },
};

// Platforms with real capture surfaces but no `--pf-*` token in
// 06-platform-hues.css. Recorded so the gap is a stated fact rather than
// something each caller rediscovers. Callers degrade to their own neutral
// fallback (`--chart-N`) — they never fabricate a token.
// 2026-09-24 optimize-16 (Small L item 2) — youtubemusic and twitch now have
// real --pf-* tokens (see PLATFORM_PAINT above); bluesky remains the one
// captured platform with no chart-paint token.
export const PF_TOKEN_GAP = Object.freeze(['bluesky']);

// Hue used when a platform key is not in the table at all (custom/unknown).
export const FALLBACK_HUE = 265;

// ─── Paint — a MIRROR of styles/06-platform-hues.css ────────────────────────
// Keyed by TOKEN name (`--pf-<key>`), which is why `twitter` maps to `x` and
// `applemusic` maps to `apple` above. Every field below is asserted against the
// stylesheet by tests/platform-palette-single-source.test.js; do not edit here
// without editing the stylesheet (and vice versa) — the test will catch it.
//
//   hue/chroma/lLight/lDark → the oklch() components of `--pf-<k>` in `:root`
//                             and `:root[data-mode="dark"]`.
//   inkLight/inkDark        → `--pf-<k>-ink` in the same two blocks.
//   dash                    → `--pf-<k>-dash` ('none' = no dash pattern).
//   shape                   → `--pf-<k>-shape`.
export const PLATFORM_PAINT = {
  // SOCIAL group — chroma 0.17, brand-resonant hue.
  instagram: { hue: 350, chroma: 0.17, lLight: 0.50, lDark: 0.76, dash: 'none', shape: 'circle' },
  facebook: { hue: 258, chroma: 0.17, lLight: 0.52, lDark: 0.80, dash: '6 3', shape: 'square' },
  tiktok: { hue: 195, chroma: 0.17, lLight: 0.42, lDark: 0.74, dash: '2 2', shape: 'triangle' },
  youtube: { hue: 22, chroma: 0.17, lLight: 0.50, lDark: 0.74, dash: '8 3 2 3', shape: 'diamond' },
  x: { hue: 285, chroma: 0.17, lLight: 0.50, lDark: 0.78, dash: '1 4', shape: 'cross' },
  // STREAMING group — chroma 0.115, hues cooled off the social brand anchor.
  spotify: { hue: 160, chroma: 0.115, lLight: 0.40, lDark: 0.72, dash: '4 2', shape: 'circle' },
  apple: { hue: 325, chroma: 0.115, lLight: 0.52, lDark: 0.78, dash: '10 4', shape: 'square' },
  amazon: { hue: 215, chroma: 0.115, lLight: 0.48, lDark: 0.78, dash: '3 3 8 3', shape: 'triangle' },
  pandora: { hue: 245, chroma: 0.115, lLight: 0.50, lDark: 0.80, dash: '12 3', shape: 'diamond' },
  soundcloud: { hue: 65, chroma: 0.115, lLight: 0.40, lDark: 0.70, dash: '5 2 1 2', shape: 'cross' },
  // 2026-09-24 optimize-16 (Small L item 2) — closes the youtubemusic/twitch
  // PF_TOKEN_GAP; see styles/06-platform-hues.css for the hue-placement
  // rationale (a real gap in the hue wheel with >=14deg margin from every
  // other platform, the resolver's own collision tolerance).
  youtubemusic: { hue: 6, chroma: 0.115, lLight: 0.50, lDark: 0.76, dash: '9 2 3 2', shape: 'circle' },
  twitch: { hue: 305, chroma: 0.17, lLight: 0.50, lDark: 0.78, dash: '7 4 1 4', shape: 'triangle' },
};

// Every `--pf-<k>-ink` in the stylesheet is one of these two flat values (the
// ink target is the platform FILL, not the page background), so they are
// declared once instead of repeated ten times.
export const PAINT_INK_LIGHT = 'oklch(98% 0 0)';
export const PAINT_INK_DARK = 'oklch(16% 0 0)';

// The allow-list `pfColorVar()` checks a caller-supplied key against before it
// is ever embedded in a returned string — an unexpected platform key can never
// produce anything beyond the caller's own safe fallback (no injection
// surface). This replaces three hand-maintained copies of the same Set.
export const PF_TOKEN_KEYS = new Set(Object.keys(PLATFORM_PAINT));

// ─── Lookups ────────────────────────────────────────────────────────────────

// Strip the compound suffix (`_2`, `_3`) to get the base platform key.
// `instagram_2` → `instagram`. This is the ONE implementation; lib.js
// `basePlatform()` delegates here. Deliberately does NOT lowercase — callers
// that need case-insensitive matching lowercase at their own boundary (see
// pfTokenKey), because basePlatform()'s return value is also used as a display
// value in places and forcing case would change rendered text.
export function basePlatformKey(platformKey) {
  return String(platformKey || '').replace(/_\d+$/, '');
}

// The identity record for a platform key, or null when unknown.
export function platformIdentity(platformKey) {
  return PLATFORM_IDENTITY[basePlatformKey(platformKey)] || null;
}

// The brand hex for a platform key, or null when the platform has none.
export function platformBrandHex(platformKey) {
  const id = platformIdentity(platformKey);
  return id && id.brandHex ? id.brandHex : null;
}

// The `--pf-<token>` key for a platform, or null when 06-platform-hues.css has
// no token for it. Case-insensitive, compound-suffix tolerant, and alias-aware
// (`applemusic` → `apple`, `twitter` → `x`).
//
// NOTE (intentional behavior change, U10-08): the three private copies this
// replaces each aliased only `applemusic` → `apple` and therefore dropped X to
// a generic `--chart-N` rotation even though `--pf-x` exists. Routing X through
// its own token is the correction; see the U10-08 report.
export function pfTokenKey(platformKey) {
  const base = basePlatformKey(platformKey).toLowerCase();
  if (PF_TOKEN_KEYS.has(base)) return base;
  const id = PLATFORM_IDENTITY[base];
  return id && id.pf && PF_TOKEN_KEYS.has(id.pf) ? id.pf : null;
}

// The paint record for a platform key, or null.
export function pfPaint(platformKey) {
  const token = pfTokenKey(platformKey);
  return token ? PLATFORM_PAINT[token] : null;
}

// The canonical PAINT hue (the `--pf-*` hue), or null. This is what a chart
// must use to reason about "are these two series the same color?" for a series
// painted with a `var(--pf-…)` token.
export function pfPaintHue(platformKey) {
  const paint = pfPaint(platformKey);
  return paint ? paint.hue : null;
}

// The canonical dash pattern for a platform, or null when the platform has no
// token OR its token's dash is `none` (Instagram — a solid line by design).
// Returning null for `none` matters: a caller reaching for a dash to SEPARATE
// two colliding series must not be handed "no dash at all".
export function pfDash(platformKey) {
  const paint = pfPaint(platformKey);
  return paint && paint.dash && paint.dash !== 'none' ? paint.dash : null;
}

// The canonical mark shape for a platform, or null.
export function pfShape(platformKey) {
  const paint = pfPaint(platformKey);
  return paint ? paint.shape : null;
}

// `var(--pf-<token>)` for a platform, with an optional CSS fallback baked in.
// Returns `fallback` (default '') when the platform has no token, so a caller
// degrades honestly instead of emitting a token that does not exist.
export function pfColorVar(platformKey, fallback = '') {
  const token = pfTokenKey(platformKey);
  if (!token) return fallback;
  return fallback ? `var(--pf-${token}, ${fallback})` : `var(--pf-${token})`;
}

// The `--chart-N` rotation the split-bar/group-band surfaces fall back to when
// a platform has no token. Hoisted here so the three callers that shared the
// exact same expression share one implementation too.
export function chartRotationVar(index) {
  return `var(--chart-${(Number(index) || 0) % 6 + 1})`;
}
