'use strict';

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');

const ASSET_TYPES = Object.freeze({
  creativeFirstFrame: 'creative_first_frame',
});

const ALLOWED_ASSET_TYPES = new Set(Object.values(ASSET_TYPES));
const ALLOWED_MIME_TYPES = new Set(['image/jpeg']);
const MAX_BYTES = 300 * 1024;

function _isPositiveInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

function insertPostVisualAssetIfMissing({
  postId,
  assetType,
  mimeType,
  width = null,
  height = null,
  bytes,
  source,
  generatedAt = null,
}) {
  if (!_isPositiveInt(postId)) {
    return { ok: false, inserted: false, reason: 'invalid_post_id' };
  }
  if (!ALLOWED_ASSET_TYPES.has(assetType)) {
    return { ok: false, inserted: false, reason: 'invalid_asset_type' };
  }
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return { ok: false, inserted: false, reason: 'invalid_mime_type' };
  }
  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    return { ok: false, inserted: false, reason: 'invalid_bytes' };
  }
  if (bytes.length > MAX_BYTES) {
    return { ok: true, inserted: false, reason: 'too_large' };
  }
  if (typeof source !== 'string' || source.length === 0) {
    return { ok: false, inserted: false, reason: 'invalid_source' };
  }

  const db = getDbSafe();
  if (!db) return { ok: false, inserted: false, reason: 'db_unavailable' };

  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const ts = nowIso();
  const widthVal = _isPositiveInt(width) ? width : null;
  const heightVal = _isPositiveInt(height) ? height : null;
  const generatedAtVal = typeof generatedAt === 'string' && generatedAt ? generatedAt : null;

  const info = db.prepare(`
    INSERT OR IGNORE INTO post_visual_assets
      (post_id, asset_type, mime_type, width, height, byte_size, sha256, bytes,
       source, generated_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    postId, assetType, mimeType, widthVal, heightVal, bytes.length, sha256,
    bytes, source, generatedAtVal, ts, ts,
  );
  return { ok: true, inserted: info.changes === 1, sha256 };
}

module.exports = {
  ASSET_TYPES,
  MAX_BYTES,
  insertPostVisualAssetIfMissing,
};
