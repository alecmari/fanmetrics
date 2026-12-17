'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');

// Stub the electron module so the store can be loaded outside Electron.
// paths.js calls app.getPath('userData') at module load time.
const tmpBase = require('os').tmpdir();
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: {
    app: { getPath: () => tmpBase },
  },
};

const { _migratePostIndexKeys, _platformFromKey, KEY_SEP, INDEX_FORMAT_VERSION } = require('../electron/store/post-index-store');

test('legacy spotify:abc123 key is migrated to NUL-separated key', () => {
  const v1 = {
    'spotify:abc123': { id: 'abc123', platform: 'spotify' },
  };
  const result = _migratePostIndexKeys(v1);
  const expectedKey = `spotify${KEY_SEP}abc123`;
  assert.ok(Object.prototype.hasOwnProperty.call(result, expectedKey),
    `expected key "${expectedKey}" to exist in migrated index`);
  assert.equal(result['spotify:abc123'], undefined, 'old colon-separated key should be gone');
  assert.deepEqual(result[expectedKey], { id: 'abc123', platform: 'spotify' });
});

test('key with colon in post ID: only first colon is used as separator', () => {
  const v1 = {
    'spotify:abc:123': { id: 'abc:123', platform: 'spotify' },
  };
  const result = _migratePostIndexKeys(v1);
  // Platform is 'spotify', postId is 'abc:123'
  const expectedKey = `spotify${KEY_SEP}abc:123`;
  assert.ok(Object.prototype.hasOwnProperty.call(result, expectedKey),
    `expected key "${expectedKey}" to exist in migrated index`);
  assert.equal(result['spotify:abc:123'], undefined, 'old key should be gone');
  assert.deepEqual(result[expectedKey], { id: 'abc:123', platform: 'spotify' });
});

test('_formatVersion is set to INDEX_FORMAT_VERSION on migrated index', () => {
  const v1 = {
    'instagram:post123': { id: 'post123', platform: 'instagram' },
  };
  const result = _migratePostIndexKeys(v1);
  assert.equal(result._formatVersion, INDEX_FORMAT_VERSION,
    '_formatVersion should be set to current version after migration');
});

test('already-migrated index (has _formatVersion: 2) is returned unchanged', () => {
  const v2 = {
    _formatVersion: INDEX_FORMAT_VERSION,
    [`tiktok${KEY_SEP}vid999`]: { id: 'vid999', platform: 'tiktok' },
  };
  const result = _migratePostIndexKeys(v2);
  // Should be the exact same reference (returned as-is)
  assert.strictEqual(result, v2, 'already-migrated index should be returned as-is');
});

test('key with no colon is kept as-is during migration', () => {
  const v1 = {
    'barekey': { id: 'barekey' },
  };
  const result = _migratePostIndexKeys(v1);
  assert.ok(Object.prototype.hasOwnProperty.call(result, 'barekey'),
    'key with no colon should be preserved unchanged');
  assert.deepEqual(result['barekey'], { id: 'barekey' });
});

// SA-002: POST_INDEX.REFRESH derives platformKey via _platformFromKey now that
// the store keys with NUL. Cover v2/v1/bare/garbage shapes so the IPC handler
// stays correct as the store evolves.
test('_platformFromKey: NUL-keyed v2 entry returns the platform segment', () => {
  const key = `instagram_2${KEY_SEP}ABC123`;
  assert.equal(_platformFromKey(key), 'instagram_2');
});

test('_platformFromKey: legacy colon-keyed entry returns the colon prefix', () => {
  // Only the FIRST colon is significant (matches _migratePostIndexKeys).
  assert.equal(_platformFromKey('spotify:abc:123'), 'spotify');
});

test('_platformFromKey: bare key (no separator) returns null so caller falls back', () => {
  assert.equal(_platformFromKey('barekey'), null);
});

test('_platformFromKey: rejects non-string and empty input', () => {
  assert.equal(_platformFromKey(''), null);
  assert.equal(_platformFromKey(null), null);
  assert.equal(_platformFromKey(undefined), null);
  assert.equal(_platformFromKey(42), null);
  assert.equal(_platformFromKey({}), null);
});

test('_formatVersion entry in v1 index is not itself re-keyed', () => {
  const v1 = {
    _formatVersion: 1,
    'youtube:vid001': { id: 'vid001', platform: 'youtube' },
  };
  const result = _migratePostIndexKeys(v1);
  // _formatVersion should be INDEX_FORMAT_VERSION (2), not re-keyed as a post
  assert.equal(result._formatVersion, INDEX_FORMAT_VERSION);
  // Should not contain a key with NUL separator that starts with '_formatVersion'
  for (const key of Object.keys(result)) {
    assert.ok(
      !key.includes(KEY_SEP) || !key.startsWith('_formatVersion'),
      `should not create NUL-separated key from _formatVersion, got: ${JSON.stringify(key)}`
    );
  }
});
