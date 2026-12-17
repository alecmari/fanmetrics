'use strict';

// Verifies the ToS guard (electron/tos-guard.js) under the PUBLIC posture:
//  - scrapers are OFF by default; SA_ENABLE_SCRAPERS=1 opts in
//  - SA_DISABLE_LEGACY_COLLECTION=1 restores the compliant posture and re-blocks
//    any platform in BLOCKED_PLATFORMS
//  - DROPPED platforms (twitter) always throw E_TOS_BLOCKED — the legacy toggle
//    does NOT revive them
//  - sanctioned platforms always pass
//
// These tests SAVE, MUTATE, and RESTORE the env var around each assertion so
// they exercise both the internal (allowed) and compliant (disabled) branches
// deterministically.

const test = require('node:test');
const assert = require('node:assert');
const tosGuard = require('../electron/tos-guard');

function withDisableEnv(value, fn) {
  const prev = process.env.SA_DISABLE_LEGACY_COLLECTION;
  if (value === undefined) delete process.env.SA_DISABLE_LEGACY_COLLECTION;
  else process.env.SA_DISABLE_LEGACY_COLLECTION = value;
  try { return fn(); }
  finally {
    if (prev === undefined) delete process.env.SA_DISABLE_LEGACY_COLLECTION;
    else process.env.SA_DISABLE_LEGACY_COLLECTION = prev;
  }
}

function withOptInEnv(values, fn) {
  const keys = ['ALLOW_LEGACY_COLLECTION', 'SA_ENABLE_SCRAPERS'];
  const prev = {};
  for (const k of keys) {
    prev[k] = process.env[k];
    if (values[k] === undefined) delete process.env[k];
    else process.env[k] = values[k];
  }
  try { return fn(); }
  finally {
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k];
      else process.env[k] = prev[k];
    }
  }
}

test('public build: scrapers are off by default', () => {
  withDisableEnv(undefined, () => withOptInEnv({}, () => {
    assert.equal(tosGuard.isLegacyCollectionAllowed(), false,
      'public build must default to scrapers off');
    assert.throws(() => tosGuard.assertCollectionAllowed('youtubemusic', 'scrape'),
      (err) => err && err.code === 'E_TOS_BLOCKED');
  }));
});

test('public build: SA_ENABLE_SCRAPERS=1 opts in', () => {
  withDisableEnv(undefined, () => withOptInEnv({ SA_ENABLE_SCRAPERS: '1' }, () => {
    assert.equal(tosGuard.isLegacyCollectionAllowed(), true);
    for (const p of ['instagram', 'facebook', 'tiktok', 'soundcloud', 'youtubemusic']) {
      assert.doesNotThrow(() => tosGuard.assertCollectionAllowed(p, 'scrape'),
        `${p} must collect once opted in`);
    }
  }));
});

test('SA_DISABLE_LEGACY_COLLECTION=1 beats SA_ENABLE_SCRAPERS=1', () => {
  withDisableEnv('1', () => withOptInEnv({ SA_ENABLE_SCRAPERS: '1' }, () => {
    assert.equal(tosGuard.isLegacyCollectionAllowed(), false);
  }));
});

test('SA_DISABLE_LEGACY_COLLECTION=1 restores the compliant posture', () => {
  withDisableEnv('1', () => {
    assert.equal(tosGuard.isLegacyCollectionAllowed(), false);
    // BLOCKED_PLATFORMS is the gating set; in 3.6 it carries only the dropped
    // platform, so nothing else re-blocks — but the mechanism must hold for
    // whatever the set contains.
    for (const p of tosGuard.BLOCKED_PLATFORMS) {
      assert.throws(
        () => tosGuard.assertCollectionAllowed(p, 'scrape'),
        (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === p,
        `expected ${p} to be blocked under the compliant posture`
      );
    }
  });
});

test('dropped platforms always throw — the legacy toggle does not revive them', () => {
  for (const env of [undefined, '1']) {
    withDisableEnv(env, () => {
      assert.throws(
        () => tosGuard.assertCollectionAllowed('twitter', 'scrape'),
        (err) => err && err.code === 'E_TOS_BLOCKED' && err.platform === 'twitter',
        `twitter must throw with SA_DISABLE_LEGACY_COLLECTION=${env}`
      );
    });
  }
  assert.equal(tosGuard.DROPPED_PLATFORMS.has('twitter'), true);
});

test('platform matching is case-insensitive', () => {
  assert.throws(() => tosGuard.assertCollectionAllowed('TwItTeR'), /E_TOS_BLOCKED|discontinued/);
  assert.equal(tosGuard.isBlockedPlatform('TWITTER'), true);
});

test('sanctioned platforms always pass (official APIs)', () => {
  withDisableEnv('1', () => {
    assert.doesNotThrow(() => tosGuard.assertCollectionAllowed('youtube'));
    assert.doesNotThrow(() => tosGuard.assertCollectionAllowed('twitch'));
    assert.doesNotThrow(() => tosGuard.assertCollectionAllowed('bluesky'));
    assert.doesNotThrow(() => tosGuard.assertCollectionAllowed('spotify'));
    assert.equal(tosGuard.isBlockedPlatform('youtube'), false);
  });
});

test('unknown platforms are not blocked (no false positives)', () => {
  withDisableEnv('1', () => {
    assert.doesNotThrow(() => tosGuard.assertCollectionAllowed('some_future_official_api'));
  });
});

test('disable flag only honors the exact value "1"', () => {
  for (const v of ['0', 'true', 'yes', '']) {
    withDisableEnv(v, () => {
      assert.equal(tosGuard.isLegacyCollectionAllowed(), true,
        `value ${JSON.stringify(v)} must not disable legacy collection`);
    });
  }
});
