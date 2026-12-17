'use strict';

// numbers-17 U1 — the streaming platform registry, two runtimes.
// electron/v2/read-models/presentation/platform-registry.js (main process) is
// mirrored into renderer/social/adapters/_shared/platform-registry.js (the
// renderer cannot require a main-process module). This file fails when one
// side changes alone, and pins the owner's 2026-10-12 rules: apple ≡
// applemusic; youtube (video) ≠ youtubemusic.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const MAIN_PATH = path.join(ROOT, 'electron/v2/read-models/presentation/platform-registry.js');
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/platform-registry.js');
const MAIN = require(MAIN_PATH);

function mirrorRegion(text) {
  const a = text.indexOf('// (begin mirror — keep identical)');
  const b = text.indexOf('// (end mirror)', a);
  assert.ok(a >= 0 && b > a, 'mirror markers present');
  return text.slice(a, b);
}

test('parity · the renderer mirror is textually identical to the main module', () => {
  const main = mirrorRegion(fs.readFileSync(MAIN_PATH, 'utf8')).trim();
  const twin = mirrorRegion(fs.readFileSync(TWIN_PATH, 'utf8'))
    .replace(/^export (const|function) /gm, '$1 ')
    .trim();
  assert.equal(twin, main, 'edit BOTH platform-registry modules or neither');
});

test('parity · both runtimes answer the same for every key', async () => {
  const TWIN = await import(pathToFileURL(TWIN_PATH).href);
  const keys = ['apple', 'applemusic', 'Apple', 'apple_2', 'applemusic_2', 'youtube', 'youtubemusic',
    'spotify', 'spotify_2', 'amazon', 'amazonmusic', 'pandora', 'soundcloud', 'tidal', '', null, undefined];
  for (const k of keys) {
    assert.equal(TWIN.foldStreamingPlatform(k), MAIN.foldStreamingPlatform(k), `fold ${k}`);
    assert.equal(TWIN.streamingPlatformLabel(k), MAIN.streamingPlatformLabel(k), `label ${k}`);
    assert.equal(TWIN.isStreamingPlatform(k), MAIN.isStreamingPlatform(k), `is ${k}`);
    assert.equal(TWIN.streamingPlatformOrder(k), MAIN.streamingPlatformOrder(k), `order ${k}`);
  }
  assert.deepEqual([...TWIN.STREAMING_PLATFORM_KEYS], [...MAIN.STREAMING_PLATFORM_KEYS]);
});

test('apple and applemusic are one platform; youtube and youtubemusic are two', () => {
  assert.equal(MAIN.foldStreamingPlatform('apple'), 'applemusic');
  assert.equal(MAIN.foldStreamingPlatform('applemusic'), 'applemusic');
  assert.equal(MAIN.sameStreamingPlatform('apple', 'applemusic'), true);
  assert.equal(MAIN.foldStreamingPlatform('youtube'), 'youtube');
  assert.equal(MAIN.foldStreamingPlatform('youtubemusic'), 'youtubemusic');
  assert.equal(MAIN.sameStreamingPlatform('youtube', 'youtubemusic'), false);
  assert.deepEqual(MAIN.foldStreamingPlatforms(['apple', 'applemusic', 'youtube', 'youtubemusic', 'spotify']),
    ['applemusic', 'youtube', 'youtubemusic', 'spotify']);
});

test('a second account keeps its suffix (never merged into the first)', () => {
  assert.equal(MAIN.foldStreamingPlatform('apple_2'), 'applemusic_2');
  assert.equal(MAIN.sameStreamingPlatform('spotify', 'spotify_2'), false);
  assert.equal(MAIN.streamingPlatformLabel('apple_2'), 'Apple Music (2)');
  assert.equal(MAIN.baseStreamingPlatform('apple_2'), 'applemusic');
});

test('labels match the names the app already prints; unknown keys pass through', () => {
  assert.equal(MAIN.streamingPlatformLabel('apple'), 'Apple Music');
  assert.equal(MAIN.streamingPlatformLabel('amazon'), 'Amazon Music');
  assert.equal(MAIN.streamingPlatformLabel('youtube'), 'YouTube');
  assert.equal(MAIN.streamingPlatformLabel('youtubemusic'), 'YouTube Music');
  assert.equal(MAIN.streamingPlatformLabel('soundcloud'), 'SoundCloud');
  assert.equal(MAIN.foldStreamingPlatform('Tidal'), 'tidal');
  assert.equal(MAIN.isStreamingPlatform('tidal'), false);
  assert.equal(MAIN.streamingPlatformLabel('tidal'), 'Tidal');
  assert.equal(MAIN.foldStreamingPlatform(null), '');
});
