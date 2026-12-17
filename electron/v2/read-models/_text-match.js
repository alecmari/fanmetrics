'use strict';

// Shared marker / tag-match engine (MARKER-ENGINE-AND-MIGRATIONS.md §1).
//
// ONE caption-match primitive, two callers:
//   * Goals (read-model)        — counts posts whose caption carries a configured
//                                 #tag inside a cadence window (the #tag sub-variant).
//   * Attribution (write-model) — inserts post_release_links for posts that mention
//                                 a release's configured marker (§3 / Fable).
// Both import THIS file so the match semantics are byte-identical.
//
// The match is two-pass, exactly as specced:
//   1. SQL pre-filter:  caption LIKE ? ESCAPE '\'  with pattern '%'||escapeLike(marker)||'%'
//      (cheap, index-free substring narrowing; reuses post-history's _escapeLike).
//   2. JS word-boundary post-filter (exact only):
//        new RegExp(`(?<![\\w#])${escapeRegex(marker)}(?![\\w])`, 'i').test(caption)
//      — so '#dream' never matches '#dreamcatcher', '##tag' never matches '#tag',
//      and the match is case-insensitive. SQLite has no regex, hence the JS pass.
//
// matchType:
//   'exact' (default) — word-bounded marker (the artist's chosen #tag), confidence 1.0.
//   'fuzzy'           — raw substring (SQL pre-filter only; release-title mention),
//                       confidence 0.5 — REQUIRES HUMAN REVIEW (Attribution D10, a v2 chip).
//
// Synchronous, parameterized SQL only (node:sqlite). Never throws on bad input —
// returns [] when db/accountId/marker is missing.

const { _escapeLike } = require('./post-history-read-model');

// Escape regex metacharacters so a marker is matched literally. '#' is NOT a regex
// metacharacter, so '#dreamcatcher' passes through unchanged — the leading '#' is
// then matched literally and bounded by the lookbehind/lookahead below.
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Build the word-boundary matcher for a marker. The lookbehind (?<![\w#]) refuses a
// preceding word char OR another '#' (so 'a#tag' and '##tag' don't match '#tag');
// the lookahead (?![\w]) refuses a trailing word char (so '#tag' doesn't match
// '#tagged'). Case-insensitive. A non-'#' marker ('dreamcatcher') therefore also
// will NOT match a '#'-prefixed occurrence (the '#' is in the lookbehind exclusion).
function markerRegex(marker) {
  return new RegExp(`(?<![\\w#])${escapeRegex(marker)}(?![\\w])`, 'i');
}

// Pure word-boundary test for a single caption. Empty / null caption → false.
// Exported for the rare ad-hoc caller; scanPostsForMarker compiles the regex once
// and reuses it across the row set rather than calling this per row.
function matchesMarker(caption, marker) {
  if (!caption || !marker) return false;
  return markerRegex(marker).test(String(caption));
}

/**
 * scanPostsForMarker(db, accountId, marker, { releaseId, matchType }) →
 *   Array<{ postId, caption, publishedAt, platformKey, basePlatform,
 *            releaseId, matchType, confidence }>
 *
 * The documented minimal shape is { postId, caption, matchType, confidence }; this
 * returns a SUPERSET (publishedAt/platformKey/basePlatform for the Goals read-model's
 * window+platform filtering; releaseId echoed for the Attribution write-model's link
 * insert). The MATCH SEMANTICS are byte-identical to the spec.
 *
 * @param {object}  db          - node:sqlite DatabaseSync (synchronous)
 * @param {string}  accountId   - tenant scope
 * @param {string}  marker      - e.g. '#dreamcatcher' or 'dreamcatcher'
 * @param {object} [opts]
 * @param {string} [opts.releaseId] - release to link (echoed; the scan does not filter on it)
 * @param {string} [opts.matchType='exact'] - 'exact' (word-bounded) | 'fuzzy' (substring, review)
 */
function scanPostsForMarker(db, accountId, marker, { releaseId = null, matchType = 'exact' } = {}) {
  if (!db || !accountId || marker == null || String(marker) === '') return [];
  const type = matchType === 'fuzzy' ? 'fuzzy' : 'exact';
  const confidence = type === 'fuzzy' ? 0.5 : 1.0;

  const pattern = `%${_escapeLike(String(marker))}%`;

  // ORDER BY published_at DESC, NULLs last — expressed via the (IS NULL) ASC idiom
  // (matches playlisting-read-model) so it does not depend on `NULLS LAST` syntax.
  let rows;
  try {
    rows = db.prepare(
      `SELECT p.id, p.caption, p.published_at, p.platform_key, p.base_platform
         FROM posts p
        WHERE p.account_id = ?
          AND p.deleted_at IS NULL
          AND p.caption IS NOT NULL
          AND p.caption LIKE ? ESCAPE '\\'
        ORDER BY (p.published_at IS NULL) ASC, p.published_at DESC`
    ).all(accountId, pattern);
  } catch (_) {
    return [];
  }

  // Pass 2 (exact only): word-boundary verification with one compiled regex.
  const re = type === 'exact' ? markerRegex(String(marker)) : null;

  const out = [];
  for (const r of rows) {
    if (re && !re.test(r.caption)) continue; // exact: drop substring-only false positives
    out.push({
      postId: r.id,
      caption: r.caption,
      publishedAt: r.published_at || null,
      platformKey: r.platform_key,
      basePlatform: r.base_platform,
      releaseId: releaseId || null,
      matchType: type,
      confidence,
    });
  }
  return out;
}

module.exports = { scanPostsForMarker, matchesMarker, markerRegex, escapeRegex, _escapeLike };
