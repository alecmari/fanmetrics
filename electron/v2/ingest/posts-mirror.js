'use strict';

const { mirror } = require('./mirror');
const { upsertPost, upsertMetricPoint } = require('../write-models/posts');
const { getBasePlatform } = require('../db/helpers/platform');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');

/**
 * Mirror merged posts into SQLite posts + post_metric_points.
 * contextScrapedAt is the snapshot's scraped_at (stable across reruns so
 * metric points dedupe correctly on UNIQUE(post_id, captured_at)).
 * Called from post-index-store.mergePostsIntoIndex after atomicWriteSync.
 */
function mirrorPosts(accountId, platform, posts, { contextScrapedAt } = {}) {
  // Never mirror data for a tombstoned (removed) account — the entry-level
  // isTombstoned check in saveAnalyticsData may have run BEFORE a concurrent
  // removeAccount wrote the tombstone + purged; this is the under-the-lock
  // backstop that keeps an in-flight scrape from re-inserting an orphan row.
  try {
    const { isTombstoned } = require('../../store/accounts-store');
    if (isTombstoned(accountId)) return;
  } catch (_) { /* accounts-store unavailable in some contexts — fall through */ }
  if (!Array.isArray(posts) || posts.length === 0) return;
  const db = getDbSafe();
  if (!db) return;

  mirror(() => {
    const base = getBasePlatform(platform);
    withTransaction(() => {
      for (const post of posts) {
        if (!post.id) continue;
        const capturedAt = contextScrapedAt || post.lastRefreshed || post.lastSeen || post.indexedAt || null;
        if (!capturedAt) continue;
        // Thread the same stable capturedAt in as contextScrapedAt so relative
        // date labels ("3 days ago") anchor to the scrape's moment, not to
        // `new Date()` at write time — see upsertPost's contextScrapedAt doc.
        const result = upsertPost({ accountId, platformKey: platform, basePlatform: base, post, indexedAt: post.indexedAt, contextScrapedAt: capturedAt });
        if (result && result.id) {
          upsertMetricPoint({
            postId: result.id,
            capturedAt,
            likes: post.likes ?? null,
            comments: post.comments ?? null,
            views: post.views ?? null,
            shares: post.shares ?? null,
            saves: post.saves ?? null,
            engagementRate: post.engagementRate ?? null,
            payload: post,
          });
        }
      }
    });
  }, { op: 'mirror-posts', context: { accountId, platform, count: posts.length } });
}

/**
 * Mirror a single post-index update into SQLite (post + new metric point).
 * Called from post-index-store.updatePostInIndex after atomicWriteSync.
 * updatedEntry is the merged entry returned by the JSON store; uses
 * updatedEntry.lastRefreshed as the stable capturedAt.
 */
function mirrorPostUpdate(accountId, platform, updatedEntry) {
  // Never mirror data for a tombstoned (removed) account — the entry-level
  // isTombstoned check in saveAnalyticsData may have run BEFORE a concurrent
  // removeAccount wrote the tombstone + purged; this is the under-the-lock
  // backstop that keeps an in-flight scrape from re-inserting an orphan row.
  try {
    const { isTombstoned } = require('../../store/accounts-store');
    if (isTombstoned(accountId)) return;
  } catch (_) { /* accounts-store unavailable in some contexts — fall through */ }
  if (!updatedEntry || !updatedEntry.id) return;
  const db = getDbSafe();
  if (!db) return;

  mirror(() => {
    const base = getBasePlatform(platform);
    const capturedAt = updatedEntry.lastRefreshed || updatedEntry.lastSeen || null;
    if (!capturedAt) return;
    const result = upsertPost({ accountId, platformKey: platform, basePlatform: base, post: updatedEntry, indexedAt: updatedEntry.indexedAt, contextScrapedAt: capturedAt });
    if (result && result.id) {
      upsertMetricPoint({
        postId: result.id,
        capturedAt,
        likes: updatedEntry.likes ?? null,
        comments: updatedEntry.comments ?? null,
        views: updatedEntry.views ?? null,
        shares: updatedEntry.shares ?? null,
        saves: updatedEntry.saves ?? null,
        engagementRate: updatedEntry.engagementRate ?? null,
        payload: updatedEntry,
      });
    }
  }, { op: 'mirror-post-update', context: { accountId, platform } });
}

module.exports = { mirrorPosts, mirrorPostUpdate };
