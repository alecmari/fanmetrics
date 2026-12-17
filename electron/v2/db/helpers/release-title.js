'use strict';

// Canonical release-title normalization — the SINGLE source of truth.
//
// A scraped Spotify post's caption (a track title) is matched to an imported
// release by running both through this and comparing. buildReleaseKey() builds a
// release's canonical_key as `title:<normalizeReleaseTitle(title)>`, the
// post-history / post-detail read models normalize a caption the same way, and
// the CSV parsers key their in-file de-dup on it. ALL of these MUST agree
// byte-for-byte or enrichment silently stops matching — so the rule lives here
// once, never copied.
//
// Rule: lowercase → NFKD → strip parenthesized feature credits → collapse any
// run of non-[a-z0-9] to a single space → trim. Returns '' for empty/garbage
// input.
//
// Feature-credit stripping: a parenthesized/bracketed group whose first word is
// feat / ft / featuring is removed BEFORE punctuation-collapsing, so a platform
// that credits the feature ("September (feat. Ava Lindqvist)", Apple) resolves to
// the SAME key as one that doesn't ("September", Spotify) — they are the same
// recording and must not split into two releases. Only PARENTHESIZED credits are
// stripped, and only the feat/ft/featuring keywords: a bare "with" inside a title
// ("Deal With It") is deliberately left intact, as is any non-credit parenthetical
// ("(Live)", "(Remix)").
function normalizeReleaseTitle(title) {
  return String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[([{][^)\]}]*\b(?:feat|ft|featuring)\b[^)\]}]*[)\]}]?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

module.exports = { normalizeReleaseTitle };
