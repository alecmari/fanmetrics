'use strict';

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { upsertComments } = require('../write-models/comments');
const { getBasePlatform } = require('../db/helpers/platform');
const { getDbSafe } = require('../db/helpers/db-safe');

function _resolvePostId(db, accountId, platformKey, externalPostId) {
  if (!externalPostId) return null;
  try {
    const row = db.prepare(
      'SELECT id FROM posts WHERE account_id = ? AND platform_key = ? AND external_post_id = ? LIMIT 1'
    ).get(accountId, platformKey, String(externalPostId));
    return row ? row.id : null;
  } catch (_) { return null; }
}

/**
 * Import comment snapshots for one account.
 * Files: <dataDir>/<accountId>/comments/<platform>-<YYYY-MM-DD>.json
 * captured_at = snapshot.saved_at (stable, store-provided).
 * @param {object} [options]
 * @param {string|null} [options.sinceDate] FIX-154: inclusive 'YYYY-MM-DD' floor;
 *   files dated before it are skipped. Omitted/null keeps the original behaviour.
 * Returns { count } of snapshots processed.
 */
function importCommentsForAccount(accountId, dataDir, options = {}) {
  const sinceDate = (options && options.sinceDate) || null;
  const db = getDbSafe();
  if (!db) return { count: 0 };
  const commentsDir = path.join(dataDir, accountId, 'comments');
  if (!fs.existsSync(commentsDir)) return { count: 0 };

  const files = fs.readdirSync(commentsDir).filter(f => /^[a-z]+(?:_\d+)?-\d{4}-\d{2}-\d{2}\.json$/.test(f));
  let count = 0;

  for (const file of files) {
    try {
      const match = file.match(/^([a-z]+(?:_\d+)?)-(\d{4}-\d{2}-\d{2})\.json$/);
      if (!match) continue;
      const [, platformKey, dateStr] = match;
      if (sinceDate && dateStr < sinceDate) continue;
      const snapshot = JSON.parse(fs.readFileSync(path.join(commentsDir, file), 'utf8'));
      if (!snapshot || !Array.isArray(snapshot.posts)) continue;
      const capturedAt = snapshot.saved_at || snapshot.scraped_at;
      if (!capturedAt) continue;
      const resolvePostId = (extId) => _resolvePostId(db, accountId, platformKey, extId);
      upsertComments({
        accountId,
        platformKey,
        basePlatform: getBasePlatform(platformKey),
        capturedAt,
        comments: snapshot.posts,
        resolvePostId,
      });
      count++;
    } catch (e) {
      log.warn(`[import-comments] ${accountId}/${file} failed:`, e.message);
    }
  }

  return { count };
}

module.exports = { importCommentsForAccount };
