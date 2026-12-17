// screens/today/platform-mark.js — the desk tiles' platform tile, with its mark.
//
// Live look 2026-11-17: Coverage heads, What changed › Audience rows and Since
// rows drew blank squares. The kit's platformTile draws only the `mark` its
// caller passes, and the desk tiles passed none. This is the one place a desk
// tile builds a platform tile: the official mark from the shared platform
// record (components/post-tile.js platformRecord, as Content draws it), the
// platform's own glyph when it has no brand mark, and the tile named in words.
//
// No DOM, no window.api.

import * as kit from '../../components/kit/index.js';
import { platformRecord } from '../../components/post-tile.js';
import { platformLogo } from '../../components/figure-kit.js';
import { getPlatformMeta } from '../../lib.js';

const baseOf = (key) => String(key || '').replace(/_\d+$/, '');

/** platformWords(key) -> the platform's name in words ("Instagram"). */
export function platformWords(key) {
  const bp = baseOf(key);
  if (!bp) return 'Platform';
  const rec = platformRecord(bp);
  if (rec && rec.label) return rec.label;
  const meta = getPlatformMeta(bp);
  return (meta && (meta.name || meta.label)) || bp;
}

/** deskPlatformTile(key, { label, size }) -> the kit tile with the platform's mark. */
export function deskPlatformTile(key, { label = null, size = 20 } = {}) {
  const bp = baseOf(key) || 'platform';
  let mark = '';
  try {
    const rec = platformRecord(bp);
    mark = rec ? rec.mark : platformLogo(bp, 14);
  } catch (_) {
    mark = '';
  }
  return kit.platformTile({ id: bp, label: label || platformWords(bp), mark }, { size });
}
