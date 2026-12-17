// renderer/social/adapters/title-key.js
// ESM mirror of electron/shared/title-key.js for the renderer process.
//
// The renderer has no access to electron/shared modules (Node CJS boundary).
// This file re-implements the same trackKey() logic so the playlisting adapter
// and release-detail adapter can group/match track titles consistently without
// crossing the IPC boundary. The two files MUST stay in sync — if you change
// the rules in electron/shared/title-key.js, update this file too.
//
// See electron/shared/title-key.js for the full design rationale.

// Single-word tokens that flag a parenthetical/bracket as a decorative
// qualifier. Tested against EVERY word in the group, not just the first, so a
// trailing-qualifier title like "(Old Band Cover)" or "(Artist Cover)"
// collapses to the same key as the base song.
const QUALIFIER_WORD = /^(?:cover|covers|feat|ft|featuring|remix|remixed|prod|produced)$/i;
// Multi-word qualifier phrase that must NOT be matched word-by-word ("by" alone
// is far too common to treat as a qualifier).
const QUALIFIER_PHRASE = /\bproduced\s+by\b/i;

/**
 * Returns true if ANY meaningful word of `inner` is a known qualifier
 * (cover / feat / remix / prod …), so the group is a decorative version tag
 * rather than part of the song title. Matching anywhere — not just the first
 * word — is what collapses the trailing-qualifier forms the user reported:
 *   "(Old Band Cover)", "(Artist Cover)", "(Acoustic Remix)".
 *
 * Trailing punctuation is stripped from each token so "feat." matches the
 * "feat" entry — CSV exports often append a dot after "feat", "ft", "prod".
 * Deliberate non-matches are preserved: "(Live)", "(Acoustic)",
 * "(Original Mix)" (no qualifier WORD — "mix" ≠ "remix"), "(Part 2)".
 * @param {string} inner - text between delimiters
 * @returns {boolean}
 */
function isQualifierGroup(inner) {
  const text = String(inner || '').trim();
  if (!text) return false;
  if (QUALIFIER_PHRASE.test(text)) return true;
  for (const raw of text.split(/\s+/)) {
    // Strip leading/trailing non-word chars (dots, commas, colons, parens) so
    // "feat." → "feat" and a stray "(remix" tail still matches.
    const word = raw.replace(/^[^\w]+/, '').replace(/[^\w]+$/, '');
    if (QUALIFIER_WORD.test(word)) return true;
  }
  return false;
}

/**
 * Produce a canonical grouping key for a track title. Used for equality
 * comparisons and Map lookups only — NEVER displayed to the user.
 *
 * "Paper Lanterns (Cover of Old Band)" → "paper lanterns"
 * "September (feat. Ava Lindqvist)" → "september"
 * "Amber Signal 2" → "amber signal 2"
 * "  Neon Nights  " → "neon nights"
 *
 * @param {string|null|undefined} title
 * @returns {string}
 */
export function trackKey(title) {
  if (title == null) return '';
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[([{]([^)\]}]*)[)\]}]?/g, (match, inner) =>
      isQualifierGroup(inner) ? '' : match,
    )
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
