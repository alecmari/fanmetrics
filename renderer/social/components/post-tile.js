// components/post-tile.js — the ONE designed fallback for a post with no
// usable thumbnail (owner rule 2026-09-27): a neutral plane carrying the kit
// platform tile (K15; 1.9 Plan B Task 15 — law C-6: no platform hue behind a
// logo, so the old platform-gradient plane is gone) and the post's type word ("Reel", "Photo", "Video",
// "Short"). Never an error sentence, never the caption — the caption is
// printed once, by the card, beneath the tile.
import { escapeHtml, getPlatformMeta } from '../lib.js';
import { platformLogo } from './figure-kit.js';
import { hasBrandMark, platformBrandGlyph } from './platform.js';
import { platformTile as kitPlatformTile } from './kit/tile.js';

const TYPE_WORDS = Object.freeze({
  reel: 'Reel', photo: 'Photo', image: 'Photo', video: 'Video', carousel: 'Carousel', post: 'Post',
  story: 'Story', short: 'Short', live: 'Live', clip: 'Clip', track: 'Track', status: 'Status',
  link: 'Link', text: 'Text',
});

/** typeWord('reel') → "Reel"; unknown strings pass through; empty → null. */
export function postTypeWord(w) {
  if (w == null || w === '') return null;
  const k = String(w).toLowerCase();
  return Object.prototype.hasOwnProperty.call(TYPE_WORDS, k) ? TYPE_WORDS[k] : String(w);
}

/**
 * platformRecord(platform) → `{ id, label, mark }`, the record the kit tile
 * takes (K15): the brand mark at 16 px and the platform's spoken name; null
 * for a platform with no registered brand mark. The kit page draws its
 * `colour` and `quiet` specimens from these same records.
 */
export function platformRecord(platform) {
  const bp = String(platform || '').replace(/_\d+$/, '');
  if (!bp || !hasBrandMark(bp)) return null;
  return { id: bp, label: getPlatformMeta(bp).name, mark: platformBrandGlyph(bp, 16) };
}

/**
 * platformTile(platform, typeLabel, { size }) → the tile's HTML. `platform` is
 * a base platform ("instagram") or an account key ("instagram_2"); `size` is
 * the logo's pixel size as before: 20 or less draws the kit's 20 px tile,
 * anything larger its 24 px tile (a wrapper clamps; it never throws, ruling
 * R55). The `.pk-tile` outer node and the type word are unchanged. A platform
 * with no registered brand mark keeps the bare logo (platformLogo).
 */
export function platformTile(platform, typeLabel, opts = {}) {
  const bp = String(platform || '').replace(/_\d+$/, '');
  const tw = postTypeWord(typeLabel);
  const size = Number(opts.size) > 0 ? Number(opts.size) : 24;
  let mark = '';
  try {
    const rec = platformRecord(bp);
    mark = rec ? kitPlatformTile(rec, { size: size <= 20 ? 20 : 24 }) : platformLogo(bp, size);
  } catch (_) {
    mark = '';
  }
  return `<span class="pk-tile" data-bp="${escapeHtml(bp)}">${mark}`
    + (tw ? `<span class="pk-tile__w">${escapeHtml(tw)}</span>` : '') + '</span>';
}
