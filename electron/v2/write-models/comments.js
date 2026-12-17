'use strict';

const log = (process.versions && process.versions.electron)
  ? require('electron-log')
  : { info: () => {}, warn: () => {}, error: () => {} };
const { getDbSafe } = require('../db/helpers/db-safe');
const { jsonStringify } = require('../db/helpers/json');
const { getBasePlatform } = require('../db/helpers/platform');
const {
  synthesizeCommentId,
  deriveContentCommentId,
  parseSynthesizedPostPart,
} = require('../db/helpers/synthesize-comment-id');
const { withTransaction } = require('../db/index');

// DB-AUDIT F9 (migration 038): likes/replies are buried in payload_json under
// scraper-specific key names. Promoting them to typed columns at insert time
// mirrors the migration's own COALESCE backfill chain exactly, so a comment
// row's typed columns and its payload_json never disagree from day one.
function _commentLikes(c) {
  const v = c.likes ?? c.like_count ?? c.likeCount ?? c.diggCount;
  return v == null ? null : v;
}
function _commentReplies(c) {
  return c.replies == null ? null : c.replies;
}

/**
 * Upsert comments from a snapshot.
 * capturedAt must be snapshot.saved_at (stable, consistent between mirror and backfill).
 * resolvePostId(externalPostId) -> integer|null looks up posts.id for linkage.
 */
function upsertComments({ accountId, platformKey, basePlatform, capturedAt, comments, resolvePostId }) {
  const db = getDbSafe();
  if (!db || !Array.isArray(comments) || comments.length === 0) return null;
  const base = basePlatform || getBasePlatform(platformKey);

  // DEEP-006/007: dedup key is (account_id, platform_key, external_comment_id,
  // external_post_id), capture-independent (so the same comment across snapshots
  // collapses to one row) but post-scoped (so two different posts that share a
  // comment id each keep their row) and account-scoped (ST-15: without account_id
  // in the key, a second account's capture could silently UPDATE the first
  // account's row and be told "skipped" with zero rows of its own — the UNIQUE
  // constraint carried no account scope at all). account_id is added to the
  // migration 049 UNIQUE constraint and to this ON CONFLICT target together.
  //
  // external_post_id is the comment's post reference: the resolved post rowid
  // when `resolvePostId` succeeds (stable — matches migration 037's own
  // backfill and every existing row: 100% of live comments already carry
  // external_post_id = CAST(post_id AS TEXT), verified against a DB copy),
  // else the scraper's raw post wrapper id/shortcode, else '' (NOT NULL so
  // SQLite dedups it).
  //
  // ST-14: that "else" is where the key used to break. The SAME comment,
  // captured once before its post resolves (postRef = raw externalPostId)
  // and again after (postRef = the resolved rowid string), minted TWO
  // different keys and landed as two rows — and post_id was absent from the
  // DO UPDATE list, so even a matching-key conflict couldn't backfill it.
  // Two fixes close this without needing to touch any already-resolved row
  // (none exist in the unresolved shape today — the live invariant above):
  //   1. post_id now IS in the DO UPDATE list (COALESCE(excluded.post_id,
  //      post_id) below) — once resolved, it only ever fills in, never regresses.
  //   2. `migrateUnresolvedKeyStmt` (below) runs immediately before the
  //      upsert whenever THIS capture resolves postId for a comment: it looks
  //      for an existing row still keyed under the raw/unresolved identity for
  //      this exact comment and, if found, migrates that row's external_post_id
  //      (and post_id) onto the resolved key IN PLACE — before the INSERT ...
  //      ON CONFLICT below runs — so the conflict lands on the migrated row
  //      instead of minting a duplicate under the new key. Idempotent (guarded
  //      by `post_id IS NULL`) and a no-op the moment nothing needs migrating.
  //
  // B1 (DEEP-006): re-scrapes used to DO NOTHING, so a comment's text/likes/replies
  // could never refresh after the first capture — stale forever. Now we keep-newest:
  //   - post_id: take excluded.* whenever it is NOT NULL (COALESCE(excluded.x, x)) —
  //     a resolution can only ever fill in or confirm the link, never erase it.
  //   - likes/replies: take excluded.* whenever it is NOT NULL (COALESCE(excluded.x, x)).
  //     A scrape that didn't surface a count should never NULL out one we already have.
  //   - text/author_name/posted_at/payload_json: take excluded.* only when the incoming
  //     capture is the same age or newer (excluded.captured_at >= captured_at), so an
  //     older/out-of-order re-scrape can never clobber fresher content.
  //   - captured_at: moves forward to MAX(excluded.captured_at, captured_at).
  // This is a genuine UPDATE (not DO NOTHING), but it never inserts a second row for
  // the same key — the dedup guarantee is untouched.
  const stmt = db.prepare(`
    INSERT INTO comments
      (account_id, platform_key, base_platform, post_id, external_comment_id, external_post_id,
       author_name, text, posted_at, captured_at, likes, replies, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, external_comment_id, external_post_id) DO UPDATE SET
      post_id      = COALESCE(excluded.post_id, post_id),
      likes        = COALESCE(excluded.likes, likes),
      replies      = COALESCE(excluded.replies, replies),
      text         = CASE WHEN excluded.captured_at >= captured_at THEN excluded.text ELSE text END,
      author_name  = CASE WHEN excluded.captured_at >= captured_at THEN excluded.author_name ELSE author_name END,
      posted_at    = CASE WHEN excluded.captured_at >= captured_at THEN excluded.posted_at ELSE posted_at END,
      payload_json = CASE WHEN excluded.captured_at >= captured_at THEN excluded.payload_json ELSE payload_json END,
      captured_at  = CASE WHEN excluded.captured_at >= captured_at THEN excluded.captured_at ELSE captured_at END
  `);
  // DO UPDATE means stmt.run().changes is 1 on BOTH a fresh insert and a conflict
  // (the row is touched either way), so it can no longer tell us which happened.
  // Existing callers/tests rely on inserted/skipped reflecting "was this a new
  // row", so check existence under the dedup key BEFORE running the upsert.
  const existsStmt = db.prepare(`
    SELECT 1 FROM comments
    WHERE account_id = ? AND platform_key = ? AND external_comment_id = ? AND external_post_id = ?
  `);
  // ST-14 self-heal: when THIS capture resolves postId for a comment that a
  // PRIOR capture wrote under the unresolved (raw externalPostId) key, migrate
  // that existing row's identity onto the resolved key in place, before the
  // upsert below runs — so the upsert's ON CONFLICT lands on the migrated row
  // (a normal keep-newest update) instead of minting a duplicate under the
  // new key. Guarded three ways: `post_id IS NULL` makes it idempotent (a
  // second run finds nothing left to migrate) and a plain no-op whenever the
  // comment was already captured post-resolution; the `NOT EXISTS` guard
  // refuses to migrate INTO a key some other row already occupies (that would
  // violate the UNIQUE constraint) — in the vanishingly unlikely event of that
  // collision, migration is skipped and the normal upsert below proceeds
  // unharmed (worst case: the old unresolved row is left orphaned, exactly the
  // pre-fix behavior, never worse).
  const migrateUnresolvedKeyStmt = db.prepare(`
    UPDATE comments
    SET external_post_id = ?, post_id = ?
    WHERE account_id = ? AND platform_key = ? AND external_comment_id = ?
      AND external_post_id = ? AND post_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM comments c2
        WHERE c2.account_id = comments.account_id
          AND c2.platform_key = comments.platform_key
          AND c2.external_comment_id = comments.external_comment_id
          AND c2.external_post_id = ?
      )
  `);

  let inserted = 0;
  let skipped = 0;

  withTransaction(() => {
    // ST-13 (final shape): `globalIdx` is now used ONLY by the content-free
    // fallback inside synthesizeCommentId — see that helper's docstring. It is
    // deliberately NOT part of the normal synthesized identity any more: it is
    // a capture-global counter (never reset per post) naming a SLOT in scrape
    // order, and slot reuse across captures made the keep-newest upsert
    // overwrite one comment's content with an unrelated comment's. The
    // synthesized identity is now derived from the comment's own
    // (author, text), so it is stable across captures and distinct for
    // distinct content.
    let globalIdx = 0;
    for (const postObj of comments) {
      // comments array can be either flat comment objects or post-level wrappers
      const postComments = Array.isArray(postObj.comments) ? postObj.comments : [postObj];
      const externalPostId = postObj.shortcode || postObj.id || null;
      const postId = resolvePostId ? (resolvePostId(externalPostId) ?? null) : null;
      // Post reference for the dedup key: prefer the resolved rowid (stable,
      // matches every existing row — see the ST-14 note above), then the raw
      // wrapper id, then '' — never null (NOT NULL column; NULL would defeat
      // dedup).
      const postRef = postId != null ? String(postId) : (externalPostId || '');

      for (let i = 0; i < postComments.length; i++) {
        const c = postComments[i];
        // Derive author/text ONCE and feed the SAME values to both the identity
        // and the stored columns — an identity computed from a differently
        // normalized author/text than the row it keys would be unreproducible,
        // and the reconciliation pass below/at boot re-derives from the STORED
        // columns.
        const authorName = c.user || c.author || c.username || null;
        const commentText = c.text || c.content || null;
        const externalCommentId = synthesizeCommentId({
          rawId: c.id || c.comment_id || '',
          externalPostId,
          index: globalIdx,
          capturedAt,
          author: authorName,
          text: commentText,
        });
        globalIdx++;
        if (postId != null && externalPostId) {
          migrateUnresolvedKeyStmt.run(
            postRef, postId,
            accountId, platformKey, externalCommentId,
            externalPostId, postRef
          );
        }
        const alreadyExists = !!existsStmt.get(accountId, platformKey, externalCommentId, postRef);
        stmt.run(
          accountId, platformKey, base, postId, externalCommentId, postRef,
          authorName,
          commentText,
          c.date || c.posted_at || null,
          capturedAt,
          _commentLikes(c),
          _commentReplies(c),
          jsonStringify(c),
        );
        if (alreadyExists) skipped++;
        else inserted++;
      }
    }
  });

  return { ok: true, inserted, skipped };
}

/**
 * ST-13 reconciliation: re-key comment rows still carrying a POSITIONAL
 * synthesized id onto the content-derived identity.
 *
 * WHY THIS IS NOT A MIGRATION FILE. migrate.js runs plain .sql only, and the
 * new identity is a sha1 of (author_name, text) — SQLite ships no hash
 * function, so the mapping is not expressible in SQL. It also cannot be a
 * write-model self-heal on capture (the `migrateUnresolvedKeyStmt` pattern
 * above): a capture-time heal only ever reaches rows whose post is scraped
 * again, and the affected rows live under 9 specific posts that may never be
 * re-captured — leaving stale-keyed rows lingering indefinitely with no path
 * out. So this is a guarded one-shot boot pass, the same house pattern as
 * `backfillPersonas` / `reconcileStaleRuns` in main.js: idempotent, safe to run
 * on every boot, a no-op the moment there is nothing left to re-key.
 *
 * WHAT IT DOES, per legacy-keyed row, newest capture first:
 *   - re-derives the canonical content id from the row's OWN stored
 *     (author_name, text) plus the raw post id recovered from the legacy id
 *     itself (the stored external_post_id is the RESOLVED rowid by then, not
 *     the raw platform id the key was built from);
 *   - if nothing occupies the canonical key → re-keys the row in place. No
 *     column but external_comment_id is touched;
 *   - if the canonical key IS occupied, the occupant is by construction the
 *     same (author, text) under the same post — i.e. the SAME real comment,
 *     stored twice by the original capturedAt-in-the-id defect. Collapse
 *     keep-newest, exactly as migration 049 collapses exact duplicates:
 *     COALESCE the loser's likes/replies into the (newer) survivor, then drop
 *     the duplicate row. Newest-first ordering is what makes the survivor the
 *     newest capture;
 *   - content is re-verified before any collapse. If an occupant's content
 *     somehow differs (a sha1 collision), the row is left ALONE and warned
 *     about. Never overwrite distinct content — that is the whole point of the
 *     fix this reconciles.
 *   - rows with neither author nor text are left alone: they keep the
 *     positional identity on purpose (see synthesize-comment-id.js's
 *     content-free fallback — merging rows we cannot prove identical is the
 *     one thing the constraint hierarchy forbids).
 *
 * Runs inside one transaction, so a crash mid-pass rolls back whole and the
 * next boot simply retries.
 */
function reconcileSynthesizedCommentIds() {
  const db = getDbSafe();
  if (!db) return null;

  const rows = db.prepare(`
    SELECT id, account_id, platform_key, external_comment_id, external_post_id,
           author_name, text, captured_at, likes, replies
    FROM comments
    WHERE external_comment_id LIKE 'syn:%'
    ORDER BY captured_at DESC, id DESC
  `).all();

  const stats = { examined: rows.length, rekeyed: 0, merged: 0, contentFree: 0, alreadyCanonical: 0, refused: 0 };
  if (!rows.length) return stats;

  const findOccupant = db.prepare(`
    SELECT id, author_name, text, likes, replies FROM comments
    WHERE account_id = ? AND platform_key = ? AND external_comment_id = ? AND external_post_id = ?
  `);
  const rekey = db.prepare('UPDATE comments SET external_comment_id = ? WHERE id = ?');
  const absorb = db.prepare('UPDATE comments SET likes = COALESCE(likes, ?), replies = COALESCE(replies, ?) WHERE id = ?');
  const dropDuplicate = db.prepare('DELETE FROM comments WHERE id = ?');

  withTransaction(() => {
    for (const row of rows) {
      const postPart = parseSynthesizedPostPart(row.external_comment_id);
      if (postPart == null) { stats.alreadyCanonical++; continue; }
      if (!row.author_name && !row.text) { stats.contentFree++; continue; }

      const canonical = deriveContentCommentId(postPart, row.author_name, row.text);
      if (canonical === row.external_comment_id) { stats.alreadyCanonical++; continue; }

      const occupant = findOccupant.get(row.account_id, row.platform_key, canonical, row.external_post_id);
      if (!occupant) {
        rekey.run(canonical, row.id);
        stats.rekeyed++;
        continue;
      }
      if (occupant.id === row.id) { stats.alreadyCanonical++; continue; }

      const sameContent = (occupant.author_name || null) === (row.author_name || null)
        && (occupant.text || null) === (row.text || null);
      if (!sameContent) {
        stats.refused++;
        log.warn(
          `[v2-comments] ST-13 reconcile REFUSED for comment id=${row.id}: the canonical key is already held by `
          + `comment id=${occupant.id} with DIFFERENT content. Leaving the row untouched (never overwrite distinct content).`
        );
        continue;
      }
      absorb.run(row.likes, row.replies, occupant.id);
      dropDuplicate.run(row.id);
      stats.merged++;
    }
  });

  return stats;
}

/**
 * PERF-152 (4): identity of THIS reconcile algorithm, for the durable
 * completion marker the boot call site keeps (see electron/main.js).
 *
 * The pass is idempotent, but it is not FREE: it selects every `syn:%` row and
 * does a per-row occupant lookup, on every single boot, forever — work whose
 * only possible outcome, once it has run to completion, is "nothing to do".
 * The marker records that this version of the algorithm finished, so later
 * boots skip it entirely.
 *
 * BUMP THIS whenever the re-keying logic changes in a way that could reach rows
 * the previous version left alone — a new content-id derivation, a change to
 * the content-free fallback, a widened row selection. A bump makes every
 * profile re-run the pass exactly once. Leaving it unchanged after such an edit
 * is the one way this marker can hide a defect.
 */
const SYNTHESIZED_ID_RECONCILE_VERSION = 1;

module.exports = {
  upsertComments,
  reconcileSynthesizedCommentIds,
  SYNTHESIZED_ID_RECONCILE_VERSION,
};
