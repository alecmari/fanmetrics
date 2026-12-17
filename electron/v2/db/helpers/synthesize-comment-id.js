'use strict';

const crypto = require('crypto');

/**
 * Returns a stable external comment id for SQLite.
 * If rawId is truthy, use it verbatim.
 * Otherwise synthesize from the comment's own CONTENT:
 *   "syn:<externalPostId>:<sha1(author \0 text) first 16 hex>"
 *
 * ── Why content, and not a position ──────────────────────────────────────────
 * This id has now been through three shapes, and the history is the argument:
 *
 *   1. "syn:<post>:<index>:<capturedAt>"  (original)
 *      capturedAt in the identity defeated the write model's capture-INDEPENDENT
 *      dedup key (ON CONFLICT(account_id, platform_key, external_comment_id,
 *      external_post_id)), so an id-less comment minted a brand-new id on every
 *      capture and every re-scrape appended a DUPLICATE row. 81 such rows
 *      measured live. Bad — but only ever additive.
 *
 *   2. "syn:<post>:<index>"  (ST-13's first fix — REVERTED here)
 *      Dropping capturedAt made the key capture-independent, but `index` is
 *      `globalIdx` from write-models/comments.js: a CAPTURE-GLOBAL counter that
 *      is never reset per post. It names a SLOT in scrape order, not a comment.
 *      Positions demonstrably shift between captures (live: post
 *      7641339513332820953's three tail comments sat at 37/38/39 in the
 *      2026-08-24 capture and 43/44/45 in the 2026-08-25 one), and the same
 *      slot demonstrably holds DIFFERENT comments in different captures (live:
 *      post 7649194394078283401 slot :108 was "Helping small creators" in the
 *      July capture and "what about life is a highway…" in the August one).
 *      Under the keep-newest upsert the second capture then OVERWRITES the
 *      first comment's text/author/payload in place — and reports it as a
 *      healthy "skipped" (already-exists) write. That is content CORRUPTION,
 *      strictly worse than duplication: a duplicate can be collapsed later, an
 *      overwritten comment is gone.
 *
 *   3. "syn:<post>:<sha1(author \0 text)>"  (this file)
 *      The identity is now a property of the comment itself, so it is stable
 *      across captures no matter where the scraper now finds it, and DISTINCT
 *      for distinct content — a slot-reuse can never again land on an unrelated
 *      row. This mirrors the ST-12 precedent exactly
 *      (src/scrapers/facebook-comments.js `_deriveCommentId`), which fixed the
 *      identical defect on the Facebook side by hashing (user, text).
 *
 * Design constraint hierarchy applied here, in order:
 *   never-overwrite-distinct-content  >  cross-capture dedup  >  row economy.
 *
 * ── Accepted tradeoffs ───────────────────────────────────────────────────────
 * - Two byte-identical comments (same author, same text) under one post collapse
 *   to a single row. This is the ST-12 tradeoff, taken knowingly: the platforms
 *   that reach this path expose no comment id at all, so there is nothing left
 *   to tell such a pair apart. Losing one row of a genuine duplicate pair is a
 *   row-economy cost; overwriting an unrelated comment is a correctness cost.
 * - An EDITED comment (same author, new text) mints a new identity rather than
 *   silently mutating history under the old one — same posture as ST-12.
 *
 * ── The content-free fallback ────────────────────────────────────────────────
 * If a comment carries neither author nor text there is no content to hash, and
 * hashing "nothing" would merge every such comment in a post into one row —
 * a merge of rows we cannot PROVE are the same, which is exactly what the
 * hierarchy above forbids. That case falls back to the original
 * position+capturedAt shape: duplicates over corruption, deliberately. It does
 * not arise on the live workspace (all 122 synthesized rows there carry text;
 * TikTok is the only platform on this path and it supplies text but no author,
 * so the hash is text-only there and still fully distinguishing).
 */

const SYN_PREFIX = 'syn:';
const CONTENT_HASH_LEN = 16;

// The content signature. Author and text are NUL-separated so ("ab", "c") and
// ("a", "bc") cannot collide.
function deriveContentCommentId(postPart, author, text) {
  const contentHash = crypto
    .createHash('sha1')
    .update(`${author || ''}\0${text || ''}`)
    .digest('hex')
    .slice(0, CONTENT_HASH_LEN);
  return `${SYN_PREFIX}${postPart || 'unknown'}:${contentHash}`;
}

function synthesizeCommentId({ rawId, externalPostId, index, capturedAt, author, text }) {
  if (rawId) return String(rawId);
  const postPart = externalPostId || 'unknown';
  const hasContent = !!(author || text);
  if (!hasContent) {
    // No content to identify by — never merge, so keep every capture distinct.
    const captureSuffix = capturedAt ? `:${capturedAt}` : '';
    return `${SYN_PREFIX}${postPart}:${index}${captureSuffix}`;
  }
  return deriveContentCommentId(postPart, author, text);
}

// ── Legacy-shape recognition, for the one-shot re-key reconciliation ─────────
// Shapes 1 and 2 above. The raw scraper post id is recoverable from the id
// itself (it is the segment right after "syn:"), which is what makes the
// reconciliation possible at all: the stored row only carries
// external_post_id, which by then is the RESOLVED posts.id rowid, not the raw
// platform id the key was built from.
//
// Greedy `(.*)` deliberately: a post id containing ':' still parses, because
// the trailing components are pinned to an integer index and an ISO timestamp.
const LEGACY_WITH_CAPTURED_AT = /^syn:(.*):(\d+):(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)$/;
const LEGACY_INDEX_ONLY = /^syn:(.*):(\d+)$/;

/**
 * Given a stored external_comment_id, return the raw post id component if it is
 * a synthesized id in one of the LEGACY (positional) shapes, else null.
 *
 * A shape-3 (content) id whose 16 hex chars happen to be all digits also
 * matches LEGACY_INDEX_ONLY. That is harmless and handled by construction: the
 * caller re-derives the content id from the same postPart and compares — for an
 * already-canonical row the two are equal and the row is skipped. Shape
 * recognition is a filter, never the decision.
 */
function parseSynthesizedPostPart(externalCommentId) {
  const id = String(externalCommentId || '');
  if (!id.startsWith(SYN_PREFIX)) return null;
  const m = LEGACY_WITH_CAPTURED_AT.exec(id) || LEGACY_INDEX_ONLY.exec(id);
  return m ? m[1] : null;
}

module.exports = {
  synthesizeCommentId,
  deriveContentCommentId,
  parseSynthesizedPostPart,
  SYN_PREFIX,
};
