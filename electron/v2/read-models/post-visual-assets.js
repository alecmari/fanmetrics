'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');

const ASSET_TYPES = Object.freeze({
  creativeFirstFrame: 'creative_first_frame',
});

const MAX_BATCH_IDS = 100;

function _mapRowToAsset(row) {
  if (!row) return null;
  const bytes = row.bytes;
  if (!bytes) return null;
  // better-sqlite3 returns BLOB as Buffer.
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const dataUrl = `data:${row.mime_type};base64,${buf.toString('base64')}`;
  return {
    mimeType: row.mime_type,
    width: row.width != null ? Number(row.width) : null,
    height: row.height != null ? Number(row.height) : null,
    byteSize: row.byte_size != null ? Number(row.byte_size) : buf.length,
    dataUrl,
    generatedAt: row.generated_at || null,
    source: row.source || null,
  };
}

function loadPostVisualAsset(postId, assetType = ASSET_TYPES.creativeFirstFrame) {
  if (!Number.isInteger(postId) || postId <= 0) return null;
  const db = getDbSafe();
  if (!db) return null;
  const row = db.prepare(`
    SELECT mime_type, width, height, byte_size, bytes, source, generated_at
    FROM post_visual_assets
    WHERE post_id = ? AND asset_type = ?
  `).get(postId, assetType);
  return _mapRowToAsset(row);
}

function loadRecentPostThumbnails(postIds, assetType = ASSET_TYPES.creativeFirstFrame) {
  const result = new Map();
  if (!Array.isArray(postIds) || postIds.length === 0) return result;
  const db = getDbSafe();
  if (!db) return result;

  const cleanIds = [];
  for (const id of postIds) {
    if (Number.isInteger(id) && id > 0) cleanIds.push(id);
    if (cleanIds.length >= MAX_BATCH_IDS) break;
  }
  if (cleanIds.length === 0) return result;

  const placeholders = cleanIds.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT post_id, mime_type, width, height, byte_size, bytes, source, generated_at
    FROM post_visual_assets
    WHERE asset_type = ? AND post_id IN (${placeholders})
  `).all(assetType, ...cleanIds);

  for (const row of rows) {
    const mapped = _mapRowToAsset(row);
    if (mapped) result.set(row.post_id, mapped.dataUrl);
  }
  return result;
}

module.exports = {
  ASSET_TYPES,
  loadPostVisualAsset,
  loadRecentPostThumbnails,
};
