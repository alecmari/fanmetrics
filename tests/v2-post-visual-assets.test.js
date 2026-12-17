'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-pva-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertPost } = require('../electron/v2/write-models/posts');
const writeModel = require('../electron/v2/write-models/post-visual-assets');
const readModel = require('../electron/v2/read-models/post-visual-assets');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `pva-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedPost() {
  upsertAccount({ id: 'acc-pva', name: 'Visual Assets Account' });
  return upsertPost({
    accountId: 'acc-pva', platformKey: 'instagram', basePlatform: 'instagram',
    post: { id: 'pva-1', caption: 'Reel', url: 'https://instagram.com/p/pva-1', type: 'video' },
    indexedAt: '2026-03-10T10:00:00.000Z',
  });
}

// Minimal valid JPEG bytes (FFD8 ... FFD9). better-sqlite3 accepts arbitrary
// Buffers; these aren't decoded so any non-empty buffer works for the BLOB
// round-trip assertion.
function fakeJpeg(size = 256) {
  const buf = Buffer.alloc(size, 0xab);
  buf[0] = 0xff; buf[1] = 0xd8; buf[2] = 0xff; buf[3] = 0xe0;
  buf[size - 2] = 0xff; buf[size - 1] = 0xd9;
  return buf;
}

test('migration creates post_visual_assets table', () => {
  freshDb();
  const row = getDb().prepare(`
    SELECT name FROM sqlite_master
    WHERE type='table' AND name='post_visual_assets'
  `).get();
  assert.equal(row && row.name, 'post_visual_assets');
});

test('insertPostVisualAssetIfMissing stores BLOB and computes sha256', () => {
  freshDb();
  const { id: postId } = seedPost();
  const bytes = fakeJpeg(1024);
  const expectedSha = crypto.createHash('sha256').update(bytes).digest('hex');

  const result = writeModel.insertPostVisualAssetIfMissing({
    postId,
    assetType: writeModel.ASSET_TYPES.creativeFirstFrame,
    mimeType: 'image/jpeg',
    bytes,
    source: 'creative-analysis',
    generatedAt: '2026-03-10T10:00:01.000Z',
  });
  assert.equal(result.ok, true);
  assert.equal(result.inserted, true);
  assert.equal(result.sha256, expectedSha);

  const row = getDb().prepare(`
    SELECT byte_size, sha256, source, mime_type, generated_at
    FROM post_visual_assets WHERE post_id = ? AND asset_type = ?
  `).get(postId, writeModel.ASSET_TYPES.creativeFirstFrame);
  assert.equal(row.byte_size, bytes.length);
  assert.equal(row.sha256, expectedSha);
  assert.equal(row.source, 'creative-analysis');
  assert.equal(row.mime_type, 'image/jpeg');
  assert.equal(row.generated_at, '2026-03-10T10:00:01.000Z');
});

test('second insert for same (post_id, asset_type) does NOT overwrite', () => {
  freshDb();
  const { id: postId } = seedPost();
  const original = fakeJpeg(512);
  const replacement = fakeJpeg(2048);

  writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes: original, source: 'creative-analysis',
  });
  const second = writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes: replacement, source: 'creative-analysis',
  });
  assert.equal(second.inserted, false, 'second insert must not overwrite');

  const stored = getDb().prepare(`
    SELECT byte_size, sha256 FROM post_visual_assets
    WHERE post_id = ? AND asset_type = 'creative_first_frame'
  `).get(postId);
  assert.equal(stored.byte_size, original.length);
  assert.equal(stored.sha256, crypto.createHash('sha256').update(original).digest('hex'));
});

test('oversized bytes are skipped without writing a row', () => {
  freshDb();
  const { id: postId } = seedPost();
  const big = Buffer.alloc(writeModel.MAX_BYTES + 1, 0xcd);

  const result = writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes: big, source: 'creative-analysis',
  });
  assert.equal(result.ok, true);
  assert.equal(result.inserted, false);
  assert.equal(result.reason, 'too_large');

  const row = getDb().prepare(`
    SELECT 1 FROM post_visual_assets WHERE post_id = ?
  `).get(postId);
  assert.equal(row, undefined);
});

test('rejects non-Buffer or non-jpeg input', () => {
  freshDb();
  const { id: postId } = seedPost();

  const r1 = writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes: 'not-a-buffer', source: 'creative-analysis',
  });
  assert.equal(r1.inserted, false);
  assert.equal(r1.reason, 'invalid_bytes');

  const r2 = writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/png',
    bytes: fakeJpeg(64), source: 'creative-analysis',
  });
  assert.equal(r2.inserted, false);
  assert.equal(r2.reason, 'invalid_mime_type');
});

test('loadPostVisualAsset returns a valid data URL', () => {
  freshDb();
  const { id: postId } = seedPost();
  const bytes = fakeJpeg(128);
  writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes, source: 'creative-analysis', generatedAt: '2026-03-10T11:00:00.000Z',
  });

  const asset = readModel.loadPostVisualAsset(postId);
  assert.ok(asset, 'asset should be returned');
  assert.equal(asset.mimeType, 'image/jpeg');
  assert.equal(asset.byteSize, bytes.length);
  assert.equal(asset.generatedAt, '2026-03-10T11:00:00.000Z');
  assert.equal(asset.source, 'creative-analysis');
  assert.match(asset.dataUrl, /^data:image\/jpeg;base64,/);
  // Round-trip the base64 payload back to the original buffer.
  const b64 = asset.dataUrl.replace(/^data:image\/jpeg;base64,/, '');
  assert.deepEqual(Buffer.from(b64, 'base64'), bytes);
});

test('loadPostVisualAsset returns null when no row exists', () => {
  freshDb();
  const { id: postId } = seedPost();
  assert.equal(readModel.loadPostVisualAsset(postId), null);
});

test('loadRecentPostThumbnails returns dataUrls only for posts with assets', () => {
  freshDb();
  const { id: postId } = seedPost();
  const bytes = fakeJpeg(64);
  writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes, source: 'creative-analysis',
  });
  const map = readModel.loadRecentPostThumbnails([postId, 9999]);
  assert.ok(map.get(postId));
  assert.match(map.get(postId), /^data:image\/jpeg;base64,/);
  assert.equal(map.get(9999), undefined);
});

test('asset row cascades on post deletion', () => {
  freshDb();
  const { id: postId } = seedPost();
  writeModel.insertPostVisualAssetIfMissing({
    postId, assetType: 'creative_first_frame', mimeType: 'image/jpeg',
    bytes: fakeJpeg(64), source: 'creative-analysis',
  });
  getDb().prepare('DELETE FROM posts WHERE id = ?').run(postId);
  const orphan = getDb().prepare(`
    SELECT 1 FROM post_visual_assets WHERE post_id = ?
  `).get(postId);
  assert.equal(orphan, undefined);
});
