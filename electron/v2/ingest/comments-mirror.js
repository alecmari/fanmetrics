'use strict';

const { mirror } = require('./mirror');
const { upsertComments } = require('../write-models/comments');
const { getBasePlatform } = require('../db/helpers/platform');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db');
const { insertCommentCaptureOutcome } = require('../write-models/held-capture-figures');

// SQLite bound-parameter safety margin for the IN (...) batches below (the
// real limit is far higher on modern SQLite, but chunking keeps us honest).
const RESOLVE_CHUNK = 500;

/**
 * PERF (N+1): build a Map-backed resolver for ALL of a snapshot's external
 * post ids up front — one SELECT ... IN (...) per chunk instead of one SELECT
 * per post inside upsertComments. The returned function keeps the exact
 * resolvePostId(externalPostId) -> integer|null callback contract that
 * write-models/comments.js expects, so the write model is untouched.
 */
function _buildPostIdResolver(db, accountId, platformKey, externalPostIds) {
  const map = new Map();
  const ids = [...new Set(
    externalPostIds.filter((id) => id != null && id !== '').map((id) => String(id))
  )];
  try {
    for (let i = 0; i < ids.length; i += RESOLVE_CHUNK) {
      const chunk = ids.slice(i, i + RESOLVE_CHUNK);
      const rows = db.prepare(`
        SELECT id, external_post_id
        FROM posts
        WHERE account_id = ? AND platform_key = ?
          AND external_post_id IN (${chunk.map(() => '?').join(',')})
      `).all(accountId, platformKey, ...chunk);
      for (const row of rows) {
        // First hit wins — mirrors the old per-row `LIMIT 1` behavior.
        if (!map.has(row.external_post_id)) map.set(row.external_post_id, row.id);
      }
    }
  } catch (_) {
    // Same posture as the old per-row resolver: lookup failures degrade to
    // "unresolved" (null post_id), never a thrown mirror.
  }
  return (externalPostId) => {
    if (!externalPostId) return null;
    const hit = map.get(String(externalPostId));
    return hit != null ? hit : null;
  };
}

/**
 * Mirror a saved comment snapshot into SQLite.
 * captured_at = snapshot.saved_at (store-provided, always present, stable for dedupe).
 * Called from comments-store.saveCommentData after atomicWriteSync.
 */
function mirrorComments(accountId, platform, snapshot) {
  if (!snapshot) return;
  const db = getDbSafe();
  if (!db) return;

  mirror(() => {
    const capturedAt = snapshot.saved_at;
    if (!capturedAt) return;

    const base = getBasePlatform(platform);
    // comments are nested under snapshot.posts[*].comments
    // Pass the posts array; upsertComments iterates the nested structure.
    const posts = Array.isArray(snapshot.posts) ? snapshot.posts : [];
    if (posts.length === 0) return;

    // One batched lookup for every post id in the snapshot (matches the
    // externalPostId derivation in upsertComments: shortcode || id).
    const resolvePostId = _buildPostIdResolver(
      db, accountId, platform,
      posts.map((p) => p.shortcode || p.id || null)
    );

    upsertComments({
      accountId,
      platformKey: platform,
      basePlatform: base,
      capturedAt,
      comments: posts,
      resolvePostId,
    });
  }, { op: 'mirror-comments', context: { accountId, platform } });

  // D6 (2026-09-27, migration 061): the per-post read outcome — how many
  // comments the post reported, how many this read came back with, and why it
  // stopped. Every field already rides on the snapshot the runner saved
  // (commentCount / comments[] / error / skipped_reason / truncated); nothing
  // new is read. Its own mirror() so an outcome failure never touches the
  // comment rows above, and one transaction so a snapshot lands all-or-nothing.
  mirrorCommentOutcomes(accountId, platform, snapshot);
}

function commentOutcomeRows(snapshot) {
  const posts = snapshot && Array.isArray(snapshot.posts) ? snapshot.posts : [];
  const out = [];
  for (const p of posts) {
    if (!p || typeof p !== 'object') continue;
    const externalPostId = p.shortcode || p.id || null;
    if (externalPostId == null || externalPostId === '') continue;
    out.push({
      externalPostId: String(externalPostId),
      postUrl: typeof p.url === 'string' ? p.url : null,
      // absent is not zero: a missing commentCount / comments list stays NULL
      reportedCount: (typeof p.commentCount === 'number' && Number.isFinite(p.commentCount)) ? p.commentCount : null,
      readCount: Array.isArray(p.comments) ? p.comments.length : null,
      stopReason: typeof p.error === 'string' ? p.error : null,
      skippedReason: typeof p.skipped_reason === 'string' ? p.skipped_reason : null,
      truncated: typeof p.truncated === 'boolean' ? p.truncated : null,
    });
  }
  return out;
}

function mirrorCommentOutcomes(accountId, platform, snapshot) {
  if (!snapshot || !accountId || !platform) return;
  const db = getDbSafe();
  if (!db) return;
  const capturedAt = snapshot.saved_at;
  if (!capturedAt) return;
  const rows = commentOutcomeRows(snapshot);
  if (rows.length === 0) return;
  const base = getBasePlatform(platform);
  mirror(() => withTransaction(() => {
    for (const r of rows) {
      insertCommentCaptureOutcome({
        accountId, platformKey: platform, basePlatform: base, capturedAt,
        source: 'comments_mirror', ...r,
      });
    }
  }), { op: 'mirror-comment-outcomes', context: { accountId, platform } });
}

module.exports = { mirrorComments, mirrorCommentOutcomes, commentOutcomeRows, _buildPostIdResolver };
