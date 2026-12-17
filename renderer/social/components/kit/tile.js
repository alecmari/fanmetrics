// components/kit/tile.js — K15, the platform tile, the artist avatar, the
// cover tile and the curator badge (1.9 Plan B, Task 15; PLAN-1.9 §5.5,
// law C-6, D26; mockups/1.9/design-direction.src.html `.pf`, `.av`, `.art`).
//
//   platformTile(platform, { size, quiet }) -> string
//   artistAvatar({ name, color, imageUrl }, { size, decorative }) -> string
//   coverTile({ title, artworkUrl, artistColor }, { size, box }) -> string
//   curatorBadge({ name }) -> string
//   artistHue(name) -> 0..359        monogram(name, { letters }) -> string
//
// THE PLATFORM TILE is the official mark on a neutral plane (`--sf-sunken-2`
// with a `--rule-faint` inset edge, the mockup's `.pf`). No platform hue ever
// sits behind a logo (law C-6). The kit never reads the brand table (ruling
// R5): the caller passes the platform record `{ id, label, mark }`, where
// `mark` is the mark's SVG markup ALREADY RENDERED by the caller. `mark` is
// trusted markup and passes through unescaped (as `sheet()` takes `body`);
// `id` and `label` are escaped. `size` is 20 (grids) or 24 (headers);
// anything else throws (a wrapper clamps instead, ruling R55). `quiet: true`
// draws the mark in `currentColor` on the same plane (eight logos in a row
// read as a set). The tile is `role="img"` named by `label`; the mark sits in
// an `aria-hidden` box, so a mark that carries its own name (platform.js's
// `platformBrandGlyph` does) is never read twice.
//
// THE ARTIST COLOUR (ruling R79). No colour is stored on an artist today.
// artistHue(name) is the one derived hue (byte for byte the rule ui.js
// `_hueForName` has always used, so no artist changes colour). `color` /
// `artistColor` win when given, and only as a HUE NUMBER (ruling R111): a
// finite number is wrapped into 0..359; anything else (a CSS colour string,
// null, NaN) is ignored and the derived hue is used, because a caller's colour
// has no contrast guarantee under the fixed ink. The hue goes out as ONE
// inline custom property on the root, `--kit-artist-h`. Never a raw colour in
// markup or a rule: lightness and chroma come from the tokens
// `--artist-l`, `--artist-c`, `--artist-ink-l`, `--artist-ink-c`,
// `--cover-tint-l`, `--cover-tint-c`, `--cover-ink-l` (styles/01-tokens.css).
//
// THE AVATAR is a disc. With `imageUrl`, the picture fills it; with none, the
// initial on the artist colour. Type floor (ruling R80): under 28 px one
// letter at 12 px; from 28 px two letters (12 px at 28, 13 px from 30).
// `size` is one of AVATAR_SIZES (today's callers: 16 18 20 22 24 28 30 32);
// anything else throws. The disc is `role="img"` named by `name`, or
// `aria-hidden` with `decorative: true` (the name is printed beside it).
// `imageUrl` goes through the kit's own copy of the safe-URL rule
// (`kitSafeImageUrl`, the same allowlist as lib.js `safeImageUrl`, which the
// kit may not import; tests/r19-kit-tile.test.js keeps the two in step): an
// unsafe URL draws the no-image state, never an <img>.
//
// THE COVER TILE: `size` 'sm' (8 px radius, a card radius less the tray
// padding) or 'lg' (14 px, the card radius); a hairline inner edge (an inset
// ring, never a border that changes the box). With art, the picture; with
// none, the first letter of the title on a tint of the artist colour (from
// the title's derived hue when no `artistColor` is given, as ui.js `cover()`
// always did). No gradient, ever. `box` (optional, px) overrides the default
// box (34 px small, 72 px large) for a caller that sizes its own frame.
// `artworkUrl` goes through the same safe-URL rule as `imageUrl`.
//
// THE ICON SHEET (commit 2, ruling R77): iconSheet(icons) draws the app's
// icon set, each icon over its name at 12 px, for the kit page's `icon-set`
// specimen. The kit may not import renderer/social/icons.js (purity), so the
// set is passed in: `icons` is `[{ name, svg }]` with `svg` trusted markup
// (icons.js icon() output); names are escaped. specimens({ icons }) is
// SPECIMENS with the sheet drawn from the given set; screens/kit/ passes the
// real set. With none passed, the sheet says so (SPECIMENS alone). In the same
// way specimens({ platforms }) draws the `colour` and `quiet` tiles from the
// real platform records the page passes (`[{ id, label, mark }]`, the marks
// the live wrapper uses); with none, from the stand-in marks drawn here.
//
// THE CURATOR BADGE (D26): a monogram on the neutral tile plane, square with
// the small radius, so it never reads as an artist disc.
//
// Pure kit module: imports only from components/kit/.

import { escapeHtml } from './_html.js';

export const TILE_SIZES = Object.freeze([20, 24]);
export const AVATAR_SIZES = Object.freeze([16, 18, 20, 22, 24, 28, 30, 32]);
export const COVER_SIZES = Object.freeze(['sm', 'lg']);

/** artistHue(name) -> the derived hue, 0..359 (the rule ui.js has always used). */
export function artistHue(name) {
  const seed = String(name || '');
  let acc = 0;
  for (let i = 0; i < seed.length; i += 1) acc = (acc * 31 + seed.charCodeAt(i)) >>> 0;
  return acc % 360;
}

/**
 * monogram(name, { letters }) -> initials, the same rule as lib.js
 * getInitials (NFKC fold, by code point, tokens that start with a letter or
 * digit first; an empty name reads "SA", the product's initials). With
 * `letters: 1`, the first of them.
 */
export function monogram(name, { letters = 2 } = {}) {
  const raw = String(name || '').trim();
  let two;
  if (!raw) two = 'SA';
  else {
    let clean = raw;
    try { clean = raw.normalize('NFKC'); } catch { /* keep raw */ }
    const wordy = clean.split(/\s+/).filter((p) => /^[\p{L}\p{N}]/u.test(p));
    if (wordy.length >= 2) two = `${Array.from(wordy[0])[0]}${Array.from(wordy[1])[0]}`.toUpperCase();
    else two = Array.from(wordy.length === 1 ? wordy[0] : clean).slice(0, 2).join('').toUpperCase();
  }
  return letters === 1 ? (Array.from(two)[0] || '') : two;
}

/** The inline style for an artist colour: one custom property, a hue (R111). */
function hueStyle(color, fallbackSeed) {
  const h = typeof color === 'number' && Number.isFinite(color) ? Math.round(color) : artistHue(fallbackSeed);
  return `--kit-artist-h:${((h % 360) + 360) % 360}`;
}

// The kit's copy of lib.js safeImageUrl (the kit may not import lib.js; the
// way monogram copies getInitials). Keep the three patterns in step with
// lib.js: tests/r19-kit-tile.test.js compares the two on a table of inputs.
const _DATA_IMAGE = /^data:image\/(?:png|jpe?g|webp|gif|avif);base64,[A-Za-z0-9+/]+={0,2}$/i;
const _COVER_SCHEME = /^sa-cover:\/\/[A-Za-z0-9_-]+$/;
const _HTTPS_CSS_SAFE = /^https:\/\/[^\s'"()\\<>`]+$/i;
/** kitSafeImageUrl(url) -> the url when it is a safe image source, else null. */
export function kitSafeImageUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  if (_DATA_IMAGE.test(url) || _COVER_SCHEME.test(url) || _HTTPS_CSS_SAFE.test(url)) return url;
  return null;
}

const text = (v) => (v === null || v === undefined ? '' : String(v).trim());

/** platformTile({ id, label, mark }, { size, quiet }) -> the tile. See the header. */
export function platformTile(platform, { size = 20, quiet = false } = {}) {
  if (!TILE_SIZES.includes(size)) throw new Error(`platformTile: size ${String(size)}; use 20 or 24`);
  const p = platform && typeof platform === 'object' ? platform : {};
  const label = text(p.label) || text(p.id);
  if (!label) throw new Error('platformTile: the platform needs a label');
  const id = text(p.id);
  return `<span class="kit-ptile kit-ptile--${size}${quiet ? ' kit-ptile--quiet' : ''}" role="img" aria-label="${escapeHtml(label)}"`
    + `${id ? ` data-platform="${escapeHtml(id)}"` : ''}>`
    + `<span class="kit-ptile__mark" aria-hidden="true">${p.mark || ''}</span></span>`;
}

/** artistAvatar({ name, color, imageUrl }, { size, decorative }) -> the disc. See the header. */
export function artistAvatar({ name, color, imageUrl } = {}, { size = 24, decorative = false } = {}) {
  if (!AVATAR_SIZES.includes(size)) throw new Error(`artistAvatar: size ${String(size)}; use one of ${AVATAR_SIZES.join(', ')}`);
  const who = text(name);
  const style = hueStyle(color, who);
  const src = kitSafeImageUrl(typeof imageUrl === 'string' ? imageUrl.trim() : imageUrl) || '';
  const named = decorative || !who ? 'aria-hidden="true"' : `role="img" aria-label="${escapeHtml(who)}"`;
  const cls = `kit-av kit-av--${size}${src ? ' kit-av--img' : ''}`;
  const inner = src
    ? `<img class="kit-av__img" src="${escapeHtml(src)}" alt="">`
    : escapeHtml(monogram(who, { letters: size >= 28 ? 2 : 1 }));
  return `<span class="${cls}" ${named} style="${style}">${inner}</span>`;
}

/** coverTile({ title, artworkUrl, artistColor }, { size, box }) -> the tile. See the header. */
export function coverTile({ title, artworkUrl, artistColor } = {}, { size = 'sm', box } = {}) {
  if (!COVER_SIZES.includes(size)) throw new Error(`coverTile: size ${String(size)}; use 'sm' or 'lg'`);
  const name = text(title);
  const src = kitSafeImageUrl(typeof artworkUrl === 'string' ? artworkUrl.trim() : artworkUrl) || '';
  const px = Number(box);
  const boxStyle = Number.isFinite(px) && px > 0 ? `--kit-cover-box:${Math.round(px)}px` : '';
  if (src) {
    return `<span class="kit-cover kit-cover--${size} kit-cover--art" aria-hidden="true"${boxStyle ? ` style="${boxStyle}"` : ''}>`
      + `<img class="kit-cover__img" src="${escapeHtml(src)}" alt=""></span>`;
  }
  const style = hueStyle(artistColor, name);
  return `<span class="kit-cover kit-cover--${size} kit-cover--none" aria-hidden="true"`
    + ` style="${[style, boxStyle].filter(Boolean).join(';')}">${escapeHtml(monogram(name, { letters: 1 }))}</span>`;
}

/** curatorBadge({ name }) -> the monogram on the neutral tile (D26). */
// `decorative: true` when the name is printed beside the badge: the badge is
// then hidden from assistive tech, so the name is read once.
export function curatorBadge({ name, decorative = false } = {}) {
  const who = text(name);
  if (!who) throw new Error('curatorBadge: needs a name');
  if (decorative) return `<span class="kit-curator" aria-hidden="true">${escapeHtml(monogram(who))}</span>`;
  return `<span class="kit-curator" role="img" aria-label="${escapeHtml(who)}">${escapeHtml(monogram(who))}</span>`;
}

/** iconSheet([{ name, svg }]) -> the set in one grid, each name under its icon. */
export function iconSheet(icons = []) {
  const list = Array.isArray(icons) ? icons.filter((i) => i && i.svg) : [];
  if (!list.length) return '<div class="kit-icons kit-icons--none">No icon set was passed in.</div>';
  return `<div class="kit-icons">${list.map((i) => `<span class="kit-icons__cell">${i.svg}`
    + `<span class="kit-icons__name">${escapeHtml(i.name)}</span></span>`).join('')}</div>`;
}

// ── states and specimens ─────────────────────────────────────────────────────

export const STATES = Object.freeze(['colour', 'quiet', 'image', 'initial', 'art-sm', 'art-lg', 'no-art', 'rest', 'icon-set']);

// Stand-in marks drawn here (the kit never reads the brand table): a
// two-colour shape per platform-like record, so `colour` and `quiet` differ.
// Their colours are token classes (13-kit-tile.css `.kit-sw-*`), not literals;
// a real caller's mark carries its own fill attributes.
const SW = (k) => `class="kit-sw kit-sw-${k}"`;
const STAND_INS = Object.freeze([
  { id: 'ring', label: 'Ring platform', mark: `<svg viewBox="0 0 16 16" width="16" height="16"><circle cx="8" cy="8" r="5.5" fill="none" stroke-width="2" ${SW('a-line')}/><circle cx="8" cy="8" r="2" ${SW('b')}/></svg>` },
  { id: 'note', label: 'Note platform', mark: `<svg viewBox="0 0 16 16" width="16" height="16"><rect x="2" y="2" width="12" height="12" rx="3.5" ${SW('b')}/><path d="M6 11V5.5l5-1V10" fill="none" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" ${SW('paper-line')}/></svg>` },
  { id: 'play', label: 'Play platform', mark: `<svg viewBox="0 0 16 16" width="16" height="16"><rect x="1.5" y="3.5" width="13" height="9" rx="2.5" ${SW('c')}/><path d="M7 6v4l3.2-2z" ${SW('paper')}/></svg>` },
  { id: 'wave', label: 'Wave platform', mark: `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M2 9.5c1.5-3 3-3 4.5 0s3 3 4.5 0 2.5-2 3 0" fill="none" stroke-width="2" stroke-linecap="round" ${SW('a-line')}/></svg>` },
]);

// Small inline pictures (no network): a 4×4 PNG in two tones.
const PIC_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAG0lEQVR4nGO4VuEFRwxwlo1JHgOcBeVAWEAOAGRmFSWtYaZNAAAAAElFTkSuQmCC';
const PIC_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAF0lEQVR4nGNw61kFRwwonEcnKuAIhQMArXIc8eHlaEIAAAAASUVORK5CYII=';

const spec = (state, label, html) => Object.freeze({ state, label, html });
const row = (html) => `<div class="kit-tile-row">${html}</div>`;
// Four sample artists whose derived hues sit at least 40 degrees apart round
// the wheel (21, 101, 246, 297), so the row shows four colours.
const FOUR = ['Delia Marsh', 'Juniper Vale', 'Owen Pike', 'Theo Marsh'];

const tiles = (list, quiet) => row(list.map((p) => platformTile(p, { size: 20, quiet })).join('')
  + platformTile(list[Math.min(1, list.length - 1)], { size: 24, quiet }));

const BASE_REST = [
  spec('image', 'An artist with a picture, 32 and 22',
    row(artistAvatar({ name: 'Juniper Vale', imageUrl: PIC_A }, { size: 32 }) + artistAvatar({ name: 'Elias Thorne', imageUrl: PIC_B }, { size: 22 }))),
  spec('initial', 'Four artists at 28 px (two letters) and 22 px (one); one at 16 px',
    row(FOUR.map((n) => artistAvatar({ name: n }, { size: 28 })).join('')
      + FOUR.map((n) => artistAvatar({ name: n }, { size: 22 })).join('')
      + artistAvatar({ name: 'Juniper Vale' }, { size: 16 }))),
  spec('art-sm', 'Small cover with art: 8 px corners and a hairline edge',
    row(coverTile({ title: 'Night Swim', artworkUrl: PIC_A }, { size: 'sm' }) + coverTile({ title: 'Low Tide', artworkUrl: PIC_B }, { size: 'sm' }))),
  spec('art-lg', 'Large cover with art: 14 px corners',
    row(coverTile({ title: 'Night Swim', artworkUrl: PIC_A }, { size: 'lg' }))),
  spec('no-art', 'No art: the first letter on a tint of the artist colour',
    row(coverTile({ title: 'Night Swim', artistColor: artistHue('Juniper Vale') }, { size: 'lg' })
      + coverTile({ title: 'Low Tide', artistColor: artistHue('Elias Thorne') }, { size: 'sm' })
      + coverTile({ title: 'Paper Moon' }, { size: 'sm' }))),
  spec('rest', 'Curator badge: a monogram on the neutral tile, never a disc',
    row(curatorBadge({ name: 'Indie Mix Weekly' }) + curatorBadge({ name: 'Groover' }) + artistAvatar({ name: 'Groover' }, { size: 24 }))),
];

/**
 * specimens({ icons, platforms }) -> the specimens, with the icon sheet drawn
 * from `icons` and the platform tiles from `platforms` (`[{ id, label, mark }]`;
 * the stand-in marks when none are given).
 */
export function specimens({ icons, platforms } = {}) {
  const marks = Array.isArray(platforms) && platforms.length ? platforms : STAND_INS;
  return Object.freeze([
    spec('colour', 'The mark in its own colours on a neutral tile, 20 and 24', tiles(marks, false)),
    spec('quiet', 'The same marks in the ink colour, read as a set', tiles(marks, true)),
    ...BASE_REST,
    spec('icon-set', 'The app\u2019s icon set: 16 grid, 1.6 stroke, round caps and joins', iconSheet(icons)),
  ]);
}

export const SPECIMENS = specimens();
