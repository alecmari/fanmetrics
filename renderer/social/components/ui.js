// components/ui.js — small shared display primitives.
//
// One home for the delta span, badge, avatar, and cover tile that the screens
// previously hand-rolled (and in the delta case, duplicated four times). Pure
// string functions, no DOM. Colors come from theme.js CSS vars or the oklch
// hue scheme in lib.js — never hardcoded hex.
import { escapeHtml, safeImageUrl } from '../lib.js';
import { artistAvatar as kitArtistAvatar, coverTile, artistHue, monogram, AVATAR_SIZES } from './kit/tile.js';
import { fmtCount } from '../lib/passport-format.js';

// Canonical `.delta` / `.delta-muted` span. `value` may be:
//   - a preformatted string (e.g. "+12.3%", "−1,204") → rendered verbatim
//   - a raw number → formatted as a signed integer with a +/− prefix
// `tone` selects the color class: 'neg' → `.delta.neg`, anything else → `.pos`.
// When `tone` is omitted and `value` is a number, the sign drives the tone.
// Empty / null / "—" renders the muted placeholder, matching the prior inline
// copies in discography/release-detail/scrapers/dashboard.
export function deltaSpan(value, tone) {
  if (value == null || value === '' || value === '—') {
    return '<span class="delta-muted">—</span>';
  }
  let text;
  let resolvedTone = tone;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '<span class="delta-muted">—</span>';
    const sign = value < 0 ? '−' : '+';
    text = `${sign}${fmtCount(Math.abs(value))}`;
    if (resolvedTone == null) resolvedTone = value < 0 ? 'neg' : 'pos';
  } else {
    text = String(value);
  }
  // DISP-5: an absent/null tone must render NEUTRAL (bare `.delta`), not green.
  // The number-branch above auto-assigns neg/pos from the sign, so a numeric
  // delta still colors; only a caller that deliberately omits the tone (e.g. a
  // tracking-start cliff that's been "neutralised") falls through to the muted
  // bare class. Keep neg/pos exactly.
  const cls = resolvedTone === 'neg' ? 'neg' : resolvedTone === 'pos' ? 'pos' : '';
  const classAttr = cls ? `delta ${cls}` : 'delta';
  return `<span class="${classAttr}">${escapeHtml(text)}</span>`;
}

// Tones map to the existing `.badge`/`.chip` color classes. We accept the
// alias set the architecture doc lists (green/red/amber/blue) and normalize
// them onto the semantic class names the stylesheet already ships.
// D-03: pos/neg aliases added for delta-style inline badges.
const BADGE_TONES = {
  muted: 'muted',
  accent: 'accent',
  accent2: 'accent2',
  success: 'success',
  warn: 'warn',
  error: 'error',
  green: 'success',
  red: 'error',
  amber: 'warn',
  blue: 'accent',
  // D-03 aliases
  pos: 'success',
  neg: 'error',
};

// `.badge` pill. `tone` is one of the keys above (default 'muted').
export function badge(text, tone = 'muted') {
  const cls = BADGE_TONES[tone] || 'muted';
  return `<span class="badge ${cls}">${escapeHtml(text)}</span>`;
}

// The artist disc. 1.9 Plan B Task 15 (K15): drawn by the kit
// (components/kit/tile.js artistAvatar) — a disc in the artist's one colour
// (ruling R79), one letter under 28 px and two from 28 (ruling R80). The hue
// is the kit's artistHue(name), the same rule this file always used, so no
// artist changes colour. Same signature; still aria-hidden (every caller
// prints the name beside it, or names the group around it). A size the kit
// does not draw snaps to the nearest kit size; a bad size takes the old
// default. Never throws (ruling R55).
function _hueForName(name) {
  return artistHue(name);
}

/** The nearest kit avatar size to `size` (px); a bad size reads `fallback`. */
export function avatarSize(size, fallback = 32) {
  const n = Number(size);
  const want = Number.isFinite(n) && n > 0 ? n : fallback;
  return AVATAR_SIZES.reduce((best, s) => (Math.abs(s - want) < Math.abs(best - want) ? s : best), AVATAR_SIZES[0]);
}

export function avatar(name, size = 32) {
  try {
    const who = String(name || '').trim();
    return kitArtistAvatar({ name: who, color: _hueForName(name) }, { size: avatarSize(size), decorative: true });
  } catch (_) {
    return '';
  }
}

// ONE ORG, ONE CHIP (QA fix, PX-mid-30).
//
// The same organization's initials were rendered four different ways in one
// app: a hue-seeded green rounded square in the topbar (this file's `avatar()`,
// which is the ARTIST-roster treatment), a grey outlined CIRCLE on Settings →
// Organization, a pale-blue rounded square on Settings → Workspace, and a
// single-letter chip on the Roster strip. Four treatments cannot all be the
// identity of one tenant, and a reader has no way to know they refer to the
// same thing.
//
// An org is NOT a roster member: there is exactly one of it, so the parametric
// per-name hue that keeps artists apart has nothing to distinguish and only
// makes org identity look like just another artist. The org chip is therefore
// the flat accent-tint square (`.org-chip`, 00-base.css) that Workspace and the
// Roster strip already used — deliberately unlike `avatar()`, so "the tenant"
// and "someone in the roster" never read as the same kind of thing. Size
// varies by context; the treatment does not.
// 1.9 Task 15 (ruling R81): the org chip is tenant identity, not an artist;
// it keeps this shape and these classes and only shares the kit's monogram.
export function orgAvatar(name, size = 24) {
  const initials = monogram(name || 'Organization');
  const radius = size >= 40 ? 12 : size >= 28 ? 9 : 7;
  return `
    <span class="ui-avatar org-chip" style="
      width:${size}px;
      height:${size}px;
      border-radius:${radius}px;
      font-size:${Math.max(12, Math.round(size * 0.42))}px;
    " aria-hidden="true">${escapeHtml(initials)}</span>
  `;
}

// Square cover tile for a release/post. 1.9 Plan B Task 15 (K15): drawn by
// the kit (components/kit/tile.js coverTile): the real artwork when a safe
// `artworkUrl` is present, otherwise the first letter of `title` on a tint
// of the title's hue — never a gradient. Same signature: `size` is the box in
// px; `radius` is still accepted and no longer used (the kit owns its two
// radii). COVER_LG_FROM: the mockup draws one cover, `.art` 34 px with 8 px
// corners (mockups/1.9/design-direction.src.html:226); the large cover's 14 px
// is the card radius (K15). A box takes the large radius from the size where
// 14 px is no rounder for its side than the mockup's 8 on 34: 14 x 34 / 8 =
// 59.5, so 60 px and up is 'lg', under 60 'sm'. The URL goes through lib.js
// safeImageUrl here (B-18/F-02, xss-a-r1-1: https, the app's own sa-cover://,
// or a base64 raster data URL; nothing that could break out of an attribute
// or a url()), and again through the kit's own copy. Never throws (R55).
// NOTE: artworkUrl is NOT in the read models yet (REWIRE-ARCHITECTURE §51).
export const COVER_LG_FROM = 60;
export function cover({ title, artworkUrl } = {}, size = 48, radius = 10) { // eslint-disable-line no-unused-vars
  const n = Number(size);
  const px = Number.isFinite(n) && n > 0 ? Math.round(n) : 48;
  try {
    return coverTile({ title, artworkUrl: safeImageUrl(artworkUrl) || '' }, { size: px >= COVER_LG_FROM ? 'lg' : 'sm', box: px });
  } catch (_) {
    return '';
  }
}
