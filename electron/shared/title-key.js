'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Canonical track-title key — for GROUPING and MATCHING only.
// ─────────────────────────────────────────────────────────────────────────────
// A pitch importer, a Groover CSV, and a SubmitHub export may all carry
// slightly different title strings for the same song:
//
//   "Paper Lanterns"
//   "Paper Lanterns (Cover of Old Band)"
//   "paper lanterns"
//   "Paper Lanterns  "    ← trailing whitespace
//
// This module produces a grouping KEY so those four strings resolve to ONE
// song bucket on the playlisting tab and match ONE release on the release-detail
// placements panel.
//
// DISPLAY TITLES ARE NEVER TOUCHED HERE — the original string is always
// preserved for rendering. The key is used only for Map lookups and equality
// tests.
//
// ── Rules (conservative by design) ───────────────────────────────────────────
// 1. Lowercase.
// 2. NFKD + strip combining diacritics so "Cœur" ≡ "Coeur" for matching.
// 3. Strip decorative parenthetical/bracket qualifiers that contain a known
//    cover/version/remix qualifier word ANYWHERE in the group (lead OR trailing):
//      (cover of …)   [cover of …]    (Old Band Cover)   (Artist Cover)
//      (feat. …)      [feat. …]       ← same as normalizeReleaseTitle
//      (ft. …)        (featuring …)
//      (remix)        [remix]          (Acoustic Remix)   (DJ XYZ Remix)
//      (prod. …)      [prod. …]        (produced by …)
//    Only strips when a qualifier WORD is present — "(Amber Signal 2)" and
//    "(Original Mix)" are NOT stripped ("green"/"mix" are not in the set;
//    "mix" ≠ "remix").
// 4. Collapse any run of non-[a-z0-9] chars to a single space.
// 5. Trim.
//
// ── What it deliberately does NOT strip ──────────────────────────────────────
// - "(Live)"   → version distinction, kept intentionally
// - "(2)"      → sequel/version number, kept
// - Bare "with" inside titles ("Deal With It")
// - Any parenthetical whose lead word is not in the qualifier set
//   ("(Amber Signal 2)", "(Acoustic)", "(Original Mix)", "(Part 2)")
//
// This is more conservative than normalizeReleaseTitle (which strips all feat
// credits unconditionally) because the pitch grouping use-case is about
// surface display, not DB key unification. We only collapse the human-error
// cases the user reported.

// Single-word tokens that flag a parenthetical/bracket as a decorative
// qualifier. Tested against EVERY word in the group (not just the first), so a
// trailing-qualifier title — "(Old Band Cover)", "(Artist Cover)" — collapses
// to the same key as the base song. Intentionally narrow — adding more is cheap,
// removing is a migration.
const QUALIFIER_WORD = /^(?:cover|covers|feat|ft|featuring|remix|remixed|prod|produced)$/i;
// Multi-word qualifier phrase that must NOT be matched word-by-word ("by" alone
// is far too common to treat as a qualifier).
const QUALIFIER_PHRASE = /\bproduced\s+by\b/i;

/**
 * Returns true if ANY meaningful word of `inner` is a known qualifier
 * (cover / feat / remix / prod …). `inner` is the text BETWEEN the delimiters
 * (with delimiters stripped). Matching anywhere — not just the first word — is
 * what collapses the trailing-qualifier forms the user reported:
 *   "(Old Band Cover)", "(Artist Cover)", "(Acoustic Remix)".
 *
 * Trailing punctuation is stripped from each token so "feat." matches the
 * "feat" entry in QUALIFIER_WORD (CSV exports often append a dot after "feat",
 * "ft", "prod"). Deliberate non-matches are preserved: "(Live)", "(Acoustic)",
 * "(Original Mix)" (no qualifier WORD — "mix" ≠ "remix"), "(Part 2)".
 * @param {string} inner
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
 * Strip qualitative parenthetical/bracket groups from a title string.
 * "Paper Lanterns (Cover of Old Band)" → "Paper Lanterns"
 * "September (feat. Ava Lindqvist)" → "September"
 * "Amber Signal 2" → "Amber Signal 2"  (no parens, untouched)
 * "(Acoustic)" → ""  (entire title is the qualifier — unlikely but honest)
 * @param {string} s
 * @returns {string}
 */
function stripQualifiers(s) {
  // Match both (...) and [...] groups. Strip only when the group's lead word
  // is a known qualifier. Repeat so nested/chained groups all collapse.
  // The closing delimiter is optional (malformed open paren from a CSV cell).
  return s.replace(/[([{]([^)\]}]*)[)\]}]?/g, (match, inner) =>
    isQualifierGroup(inner) ? '' : match,
  );
}

/**
 * Produce a canonical grouping key for a track title. The key is used for
 * equality comparisons (Map lookups, === checks) — it is NEVER displayed.
 *
 * @param {string|null|undefined} title - raw title from any source
 * @returns {string} lowercase, diacritic-free, qualifier-stripped, collapsed
 */
function trackKey(title) {
  if (title == null) return '';
  return String(title)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')   // strip combining diacritics
    .toLowerCase()
    .replace(/[([{]([^)\]}]*)[)\]}]?/g, (match, inner) =>
      isQualifierGroup(inner) ? '' : match,
    )
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

module.exports = { trackKey, stripQualifiers, isQualifierGroup };
