'use strict';

// HARD-019 — the metric-capability contract.
//
// The defect this pins: capability was decided by PLATFORM NAME, so the system
// could not express "Instagram reports views for reels but never for static
// images", could not tell a measurement from a failed read on a lifetime
// counter, and gated `shares` in one read model and not another. These tests
// hold the key (base_platform, post_type, value) and the agreement between the
// surfaces that consume it.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PLATFORMS_NO_VIEWS,
  PLATFORMS_NO_SHARES,
  PLATFORMS_NO_SAVES,
  isViewBearing,
  measuredViews,
  measuredShares,
  measuredSaves,
  viewBearingSqlExclusion,
} = require('../electron/v2/read-models/_metric-capability');

// ── The key is the SHAPE, not the platform name ──────────────────────────────

test('instagram: reels and videos are view-bearing, static images are not', () => {
  assert.equal(isViewBearing({ base_platform: 'instagram', post_type: 'reel' }), true);
  assert.equal(isViewBearing({ base_platform: 'instagram', post_type: 'video' }), true,
    'HARD-017: the scraper stores IG Reels as post_type=video — a reel-only gate nulled 210 real reels');
  assert.equal(isViewBearing({ base_platform: 'instagram', post_type: 'image' }), false);
});

test('instagram: a /reel/ permalink rescues a mis-typed post', () => {
  assert.equal(
    isViewBearing({ base_platform: 'instagram', post_type: 'image', url: 'https://instagram.com/reel/abc' }),
    true
  );
});

test('facebook is NOT shape-gated at read time — its post_type is inferred, not reported', () => {
  // FB photo/text posts demonstrably never report views (1,230 post_type='post'
  // rows, MAX=0), but src/scrapers/facebook.js INFERS the type from the resolved
  // permalink and falls back to 'post'. A video whose permalink did not resolve
  // is typed 'post', so gating its VALUE on that guess would delete a real
  // measurement. Its zeros are caught by the value rule instead, and at rest by
  // migration 054 — neither of which can delete a number.
  assert.equal(isViewBearing({ base_platform: 'facebook', post_type: 'post' }), true);
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: 'post', views: 4200 }), 4200);
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: 'post', views: 0 }), null);
});

test('facebook is NOT blanket no-views: the scraper measures real FB views', () => {
  assert.equal(PLATFORMS_NO_VIEWS.has('facebook'), false);
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: 'video', views: 13687 }), 13687);
});

test('bluesky has no impression metric on any shape', () => {
  assert.equal(PLATFORMS_NO_VIEWS.has('bluesky'), true);
  assert.equal(isViewBearing({ base_platform: 'bluesky', post_type: 'post' }), false);
  assert.equal(measuredViews({ base_platform: 'bluesky', post_type: 'post', views: 500 }), null,
    'a value on a platform with no impression metric is a fabrication whatever its size');
});

test('platforms with no shape restriction stay view-bearing for every type', () => {
  for (const type of ['video', 'photo', 'post', 'short', null]) {
    assert.equal(isViewBearing({ base_platform: 'tiktok', post_type: type }), true);
    assert.equal(isViewBearing({ base_platform: 'youtube', post_type: type }), true);
  }
});

test('an unrecorded post_type never deletes a real number', () => {
  // Structural absence must be PROVEN. A caller that did not select post_type
  // must not silently lose measurements.
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: null, views: 4200 }), 4200);
  assert.equal(measuredViews({ base_platform: 'instagram', post_type: '', views: 4200 }), 4200);
});

test('the shape gate is AUTHORITATIVE only where post_type is reported, not guessed', () => {
  // Instagram's post_type comes from the API's own media_type, so it may gate a
  // value: a "views" number on a static image is not an impression count
  // (compare-read-model's long-standing ruling, preserved here verbatim).
  assert.equal(measuredViews({ base_platform: 'instagram', post_type: 'image', views: 9999 }), null);
  // Facebook's is inferred from a permalink that may not resolve, so it may not.
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: 'post', views: 9999 }), 9999);
});

// ── The value rule: measured iff > 0 ─────────────────────────────────────────

test('measuredViews: a 0 on a lifetime counter is a failed read, never a measurement', () => {
  assert.equal(measuredViews({ base_platform: 'tiktok', post_type: 'video', views: 0 }), null);
  assert.equal(measuredViews({ base_platform: 'youtube', post_type: 'video', views: 0 }), null);
  assert.equal(measuredViews({ base_platform: 'facebook', post_type: 'video', views: 0 }), null);
});

test('measuredViews: null stays null; a positive value passes through unchanged', () => {
  assert.equal(measuredViews({ base_platform: 'tiktok', post_type: 'video', views: null }), null);
  assert.equal(measuredViews({ base_platform: 'tiktok', post_type: 'video', views: 17500000 }), 17500000);
});

test('measuredViews accepts camelCase rows too (adapter-shaped callers)', () => {
  assert.equal(measuredViews({ basePlatform: 'instagram', postType: 'image', views: 0 }), null);
  assert.equal(measuredViews({ basePlatform: 'instagram', postType: 'reel', views: 12 }), 12);
});

// ── shares / saves ───────────────────────────────────────────────────────────

test('shares: the six platforms that never collect it are ALL gated', () => {
  // The pre-fix set listed only instagram/youtube/youtubemusic, so twitch,
  // spotify and soundcloud kept printing a fabricated 0.
  for (const p of ['instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']) {
    assert.equal(PLATFORMS_NO_SHARES.has(p), true, `${p} must be gated for shares`);
    assert.equal(measuredShares({ base_platform: p, shares: 0 }), null);
  }
});

test('shares: facebook and tiktok carry real counts and are never gated', () => {
  assert.equal(PLATFORMS_NO_SHARES.has('facebook'), false);
  assert.equal(PLATFORMS_NO_SHARES.has('tiktok'), false);
  assert.equal(measuredShares({ base_platform: 'facebook', shares: 654 }), 654);
  assert.equal(measuredShares({ base_platform: 'tiktok', shares: 0 }), 0,
    'a real 0 shares on a collecting platform is an ordinary true fact and must survive');
});

test('saves: migration 039 platform list is gated; tiktok keeps its real saves', () => {
  for (const p of ['facebook', 'instagram', 'youtube', 'youtubemusic', 'twitch', 'spotify', 'soundcloud']) {
    assert.equal(PLATFORMS_NO_SAVES.has(p), true, `${p} must be gated for saves`);
    assert.equal(measuredSaves({ base_platform: p, saves: 0 }), null);
  }
  assert.equal(measuredSaves({ base_platform: 'tiktok', saves: 2443 }), 2443);
});

// ── SQL projection agrees with the JS predicate ──────────────────────────────

test('viewBearingSqlExclusion emits a clause whose params line up', () => {
  const { clause, params } = viewBearingSqlExclusion('p');
  assert.ok(clause.startsWith(' AND '), 'clause must be appendable to an existing WHERE');
  assert.equal(
    (clause.match(/\?/g) || []).length,
    params.length,
    'placeholder count must equal param count or the prepared statement mis-binds'
  );
  assert.ok(clause.includes('p.base_platform'), 'clause must be alias-scoped');
});

test('viewBearingSqlExclusion allows the empty post_type the JS predicate allows', () => {
  // isViewBearing treats "no shape recorded" as view-bearing; the SQL gate must
  // agree row-for-row or the aggregate and the row disagree on the same post.
  const { params } = viewBearingSqlExclusion('p');
  assert.ok(params.includes(''), "'' must be in the allow-list, mirroring isViewBearing");
});

test('null/undefined rows never throw', () => {
  assert.equal(measuredViews(null), null);
  assert.equal(measuredShares(undefined), null);
  assert.equal(measuredSaves(null), null);
  assert.equal(isViewBearing({}), true);
});
