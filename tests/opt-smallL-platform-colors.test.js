'use strict';

// tests/opt-smallL-platform-colors.test.js — optimize-16, unit "Small L", item 2.
//
// Every platform in the chart-paint registry (PLATFORM_PAINT, mirrored from
// styles/06-platform-hues.css) must resolve to a color, and no two platforms
// that can appear together on the same chart may resolve to the same hue —
// Twitch and YouTube Music used to fall back to a generic/duplicate color
// because they had no --pf-* token (PF_TOKEN_GAP), which is how they ended up
// sharing a swatch with something else on the Explore > Audience Growth
// chart. These are INVARIANT tests over the whole registry, not value pins.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const R = (...p) => path.resolve(__dirname, '..', ...p);

async function loadPalette() {
  return import('file://' + R('renderer', 'social', 'platform-palette.js'));
}
async function loadPlatform() {
  return import('file://' + R('renderer', 'social', 'components', 'platform.js'));
}
async function loadChartLines() {
  return import('file://' + R('renderer', 'social', 'components', 'chart-lines.js'));
}

const HUE_TOL = 14; // must track chart-lines.js's own collision tolerance

function hueDist(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

test('every platform key in PLATFORM_PAINT resolves to a var(--pf-*) color via platformPaintVar', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  const { platformPaintVar } = await loadPlatform();
  for (const key of Object.keys(PLATFORM_PAINT)) {
    const color = platformPaintVar(key);
    assert.match(color, /^var\(--pf-[a-z]+\)$/, `${key}: expected a var(--pf-*) token, got "${color}"`);
  }
});

test('every platform key in PLATFORM_IDENTITY resolves to SOME color (token or brand hex), never empty', async () => {
  const { PLATFORM_IDENTITY } = await loadPalette();
  const { platformColor } = await loadPlatform();
  for (const key of Object.keys(PLATFORM_IDENTITY)) {
    const color = platformColor(key);
    assert.ok(color && typeof color === 'string' && color.length > 0, `${key}: platformColor must never be empty`);
  }
});

test('no two platforms with a --pf-* token sit within the collision tolerance of each other, ' +
  'EXCEPT the one pre-existing documented near-miss (facebook/pandora, 13deg)', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  const entries = Object.entries(PLATFORM_PAINT);
  const collisions = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const [ka, pa] = entries[i];
      const [kb, pb] = entries[j];
      if (hueDist(pa.hue, pb.hue) < HUE_TOL) collisions.push([ka, kb].sort().join('/'));
    }
  }
  const KNOWN = ['facebook/pandora'];
  const unexpected = collisions.filter((c) => !KNOWN.includes(c));
  assert.deepEqual(unexpected, [], `unexpected same-hue platform pairs (within ${HUE_TOL}deg): ${unexpected.join(', ')}`);
});

test('youtube vs youtubemusic: distinct --pf-* tokens with distinct hues', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  assert.notEqual(PLATFORM_PAINT.youtube.hue, PLATFORM_PAINT.youtubemusic.hue);
  assert.ok(hueDist(PLATFORM_PAINT.youtube.hue, PLATFORM_PAINT.youtubemusic.hue) >= HUE_TOL,
    'YouTube and YouTube Music must not collide on the shared hue wheel');
});

test('apple vs applemusic: same identity/token by design (the read-model alias), not two colors', async () => {
  const { PLATFORM_IDENTITY } = await loadPalette();
  assert.equal(PLATFORM_IDENTITY.apple.pf, PLATFORM_IDENTITY.applemusic.pf,
    'apple/applemusic are one logical platform — same token, never two');
});

test('twitch has its own --pf-* token, distinct from every other platform hue', async () => {
  const { PLATFORM_PAINT } = await loadPalette();
  assert.ok(PLATFORM_PAINT.twitch, 'twitch must have a PLATFORM_PAINT entry');
  for (const [key, paint] of Object.entries(PLATFORM_PAINT)) {
    if (key === 'twitch') continue;
    assert.ok(hueDist(PLATFORM_PAINT.twitch.hue, paint.hue) >= HUE_TOL,
      `twitch collides with ${key} (within ${HUE_TOL}deg)`);
  }
});

test('disambiguateSeries: a Twitch + YouTube Music pair no longer collapses onto the same rendered color', async () => {
  const { disambiguateSeries } = await loadChartLines();
  const { platformPaintVar } = await loadPlatform();
  const series = [
    { points: [1, 2, 3], color: platformPaintVar('twitch'), platform: 'twitch', name: 'Twitch' },
    { points: [2, 3, 4], color: platformPaintVar('youtubemusic'), platform: 'youtubemusic', name: 'YouTube Music' },
  ];
  const out = disambiguateSeries(series);
  // Distinct hues → disambiguateSeries must not even see them as a cluster,
  // i.e. it hands the array back UNCHANGED (its own byte-identical contract).
  assert.strictEqual(out, series, 'distinct-hue series are returned untouched — no collision to resolve');
});
