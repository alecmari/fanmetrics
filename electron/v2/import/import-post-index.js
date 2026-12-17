'use strict';

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { upsertPost, upsertMetricPoint } = require('../write-models/posts');
const { getBasePlatform } = require('../db/helpers/platform');
const { withTransaction } = require('../db/index');
const { getDbSafe } = require('../db/helpers/db-safe');

const KEY_SEP = '\u0000';

function _splitKey(key) {
  const nulIdx = key.indexOf(KEY_SEP);
  if (nulIdx !== -1) return [key.slice(0, nulIdx), key.slice(nulIdx + 1)];
  const colonIdx = key.indexOf(':');
  if (colonIdx !== -1) return [key.slice(0, colonIdx), key.slice(colonIdx + 1)];
  return [null, null];
}

/**
 * Import post-index.json for one account.
 * Uses stable capturedAt per post entry for metric-point idempotency:
 *   post.lastRefreshed → post.lastSeen → post.indexedAt → null (skip metric point)
 * Returns { count } of posts processed.
 *
 * D21 (2026-09-27 optimize-16 held-writes, owner-approved): the boot path is
 * INSERT-ONLY. upsertPost({ insertOnly: true }) never rewrites an existing post
 * row (caption, type, date, payload stay as stored) and never merges into or
 * revives a Facebook twin; only a genuinely new entry becomes a row. A post
 * that is REMOVED in SQLite (deleted_at set) gets no metric point — the legacy
 * JSON index still lists some removed posts (e.g. post 338, which gained 55
 * points after its Jun 2 removal). Metric points on live posts stay
 * insert-only (ON CONFLICT DO NOTHING), exactly as before.
 * The result also reports { inserted, skippedExisting, skippedRemoved }.
 */
function importPostIndexForAccount(accountId, dataDir) {
  const db = getDbSafe();
  if (!db) return { count: 0 };
  const indexPath = path.join(dataDir, accountId, 'post-index.json');
  if (!fs.existsSync(indexPath)) return { count: 0 };

  let index;
  try {
    index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
  } catch (e) {
    // Re-throw so bootstrap-import marks this account as 'failed' and retries next boot.
    throw new Error(`post-index.json parse failed for ${accountId}: ${e.message}`);
  }

  const entries = Object.entries(index).filter(([k]) => k !== '_formatVersion');
  let count = 0;
  let inserted = 0;
  let skippedExisting = 0;
  let skippedRemoved = 0;

  withTransaction(() => {
    for (const [key, post] of entries) {
      const [platformKey, postId] = _splitKey(key);
      if (!platformKey || !postId || !post) continue;
      try {
        const result = upsertPost({
          accountId,
          platformKey,
          basePlatform: getBasePlatform(platformKey),
          post: { ...post, id: postId },
          indexedAt: post.indexedAt || null,
          insertOnly: true,
        });
        if (result && result.inserted) inserted++;
        if (result && result.skipped) {
          if (result.deleted) skippedRemoved++; else skippedExisting++;
        }
        if (result && result.id && !result.deleted) {
          const capturedAt = post.lastRefreshed || post.lastSeen || post.indexedAt || null;
          if (capturedAt) {
            upsertMetricPoint({
              postId: result.id,
              capturedAt,
              likes: post.likes ?? null,
              comments: post.comments ?? null,
              views: post.views ?? null,
              shares: post.shares ?? null,
              saves: post.saves ?? null,
              payload: post,
            });
          }
        }
        count++;
      } catch (e) {
        log.warn(`[import-post-index] ${accountId}/${key} failed:`, e.message);
      }
    }
  });

  return { count, inserted, skippedExisting, skippedRemoved };
}

module.exports = { importPostIndexForAccount };
