'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validatePlatformKey,
  isAllowedPlatform,
  getBasePlatform,
  PLATFORMS,
  CUSTOM_SCRAPER_ORDER,
  sortPlatformsForExecution,
} = require('../src/shared/platforms');

test('validatePlatformKey accepts canonical platforms', () => {
  for (const p of PLATFORMS) {
    assert.doesNotThrow(() => validatePlatformKey(p));
  }
});

test('validatePlatformKey accepts compound key like "instagram_2"', () => {
  assert.doesNotThrow(() => validatePlatformKey('instagram_2'));
  assert.doesNotThrow(() => validatePlatformKey('tiktok_3'));
});

test('validatePlatformKey rejects unknown platform "foo"', () => {
  assert.throws(() => validatePlatformKey('foo'), /Invalid platform key/);
});

test('validatePlatformKey rejects "instagram_abc" (suffix must be digits)', () => {
  assert.throws(() => validatePlatformKey('instagram_abc'), /Invalid platform key/);
});

test('validatePlatformKey rejects empty / non-string', () => {
  assert.throws(() => validatePlatformKey(''), /Invalid platform key/);
  assert.throws(() => validatePlatformKey(null), /Invalid platform key/);
  assert.throws(() => validatePlatformKey(42), /Invalid platform key/);
});

test('validatePlatformKey rejects uppercase', () => {
  assert.throws(() => validatePlatformKey('Instagram'), /Invalid platform key/);
});

test('isAllowedPlatform reflects the same allow-list', () => {
  assert.equal(isAllowedPlatform('instagram'), true);
  assert.equal(isAllowedPlatform('instagram_2'), true);
  assert.equal(isAllowedPlatform('foo'), false);
});

test('getBasePlatform strips numeric suffix', () => {
  assert.equal(getBasePlatform('instagram_2'), 'instagram');
  assert.equal(getBasePlatform('tiktok_10'), 'tiktok');
  assert.equal(getBasePlatform('youtube'), 'youtube');
  assert.equal(getBasePlatform(''), '');
});

test('custom scraper order is explicitly enterprise-prioritized', () => {
  assert.deepEqual(CUSTOM_SCRAPER_ORDER, ['facebook', 'instagram', 'tiktok']);
});

test('sortPlatformsForExecution prioritizes facebook then instagram then tiktok', () => {
  const input = ['youtube', 'tiktok', 'facebook', 'instagram', 'spotify'];
  assert.deepEqual(
    sortPlatformsForExecution(input),
    ['facebook', 'instagram', 'tiktok', 'youtube', 'spotify']
  );
});

test('sortPlatformsForExecution preserves compound platform keys', () => {
  const input = ['instagram_2', 'facebook', 'tiktok_3', 'youtube'];
  assert.deepEqual(
    sortPlatformsForExecution(input),
    ['facebook', 'instagram_2', 'tiktok_3', 'youtube']
  );
});
