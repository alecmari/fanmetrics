'use strict';

// numbers-17 F-U4 r2: the summary-card delta states each platform's own span
// (range, N of M services, ≈), never the envelope between the earliest prior
// day and the newest reading; the track-lag threshold is the registry's;
// scrape-day services read "read <day>" in the combined lifetime line; a real
// YouTube lane is never "From capture"; the ≈ is announced to assistive tech.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

async function card(combinedGain) {
  globalThis.window = { api: { v2: { discography: { load: async () => ({
    summary: [{ label: 'Catalog streams', value: 100000, delta: 3210, deltaPct: 3.3,
      anchorDate: '2026-09-24', latestCaptureDate: '2026-10-08', combinedGain }],
    releases: [], sourceMix: [],
  }) } } } };
  const { loadDiscographyVM } = await import(url('adapters/discography-adapter.js'));
  const vm = await loadDiscographyVM('acct');
  return vm.summary[0].delta;
}

test('card delta · mixed 7/9-day platforms print the span range, not the 14-day envelope', async () => {
  const d = await card({ gain: 3210, spanRange: { min: 7, max: 9 }, everySpanIsWindow: false,
    coverage: { n: 3, of: 3 }, includedPlatforms: ['spotify', 'applemusic', 'amazon'] });
  assert.match(d, /over 7–9 days/);
  assert.doesNotMatch(d, /14 days|this week/);
});

test('card delta · "this week" only when every span is the window', async () => {
  const d = await card({ gain: 500, spanRange: { min: 7, max: 7 }, everySpanIsWindow: true,
    coverage: { n: 2, of: 2 }, includedPlatforms: ['spotify', 'amazon'] });
  assert.match(d, /this week/);
  const d2 = await card({ gain: 500, spanRange: { min: 6, max: 7 }, everySpanIsWindow: false,
    coverage: { n: 2, of: 2 }, includedPlatforms: ['spotify', 'amazon'] });
  assert.doesNotMatch(d2, /this week/);
  assert.match(d2, /over 6–7 days/);
});

test('card delta · a platform with no prior reading is named as N of M, and YouTube Music adds ≈', async () => {
  const d = await card({ gain: 3210, spanRange: { min: 7, max: 9 }, everySpanIsWindow: false,
    coverage: { n: 4, of: 5 }, includedPlatforms: ['spotify', 'applemusic', 'youtubemusic', 'pandora'] });
  assert.match(d, /across 4 of 5 services/);
  assert.match(d, /^≈/);
});

test('trackLag · uses the registry 7-day threshold and names N of M tracks', async () => {
  const reg = await import(url('adapters/_shared/platform-registry.js'));
  assert.equal(reg.trackLag({ dataThrough: '2026-10-04', lifetimeFrom: '2026-10-03' }), null);
  assert.equal(reg.trackLag({ dataThrough: '2026-10-08', lifetimeFrom: '2026-10-01' }).who, 'some tracks');
  assert.equal(reg.trackLag({ dataThrough: '2026-10-08', lifetimeFrom: '2026-09-20', tracksBehind: 3, tracksRead: 10 }).who, '3 of 10 tracks');
});

test('catalogStreams · a 1-day track lag adds no "(some tracks through …)" noise', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/social/screens/music/catalog/view.js'), 'utf8');
  assert.match(src, /trackLag\(s\)/);
  assert.doesNotMatch(src, /s\.lifetimeFrom < s\.dataThrough/);
});

test('lifetimeLineRead · scrape-day services say "read", mixed names them', async () => {
  const { lifetimeLineRead } = await import(url('adapters/_shared/platform-registry.js'));
  const only = lifetimeLineRead({ value: 1000, coverage: { n: 1, of: 1 }, dataThroughTo: '2026-10-08',
    dataThroughByPlatform: [{ platform: 'youtubemusic', label: 'YouTube Music', dataThrough: '2026-10-08' }], platforms: ['youtubemusic'] });
  assert.match(only, /read Oct 8/);
  assert.doesNotMatch(only, /through/);
  const mixed = lifetimeLineRead({ value: 5000, coverage: { n: 2, of: 2 }, dataThroughTo: '2026-10-08',
    dataThroughByPlatform: [{ platform: 'spotify', label: 'Spotify', dataThrough: '2026-10-05' }, { platform: 'youtubemusic', label: 'YouTube Music', dataThrough: '2026-10-08' }],
    platforms: ['spotify', 'youtubemusic'] });
  assert.match(mixed, /through Oct 5/);
  assert.match(mixed, /YouTube Music read Oct 8/);
});

test('sourceIsCapture · a bare youtube API lane stays "From API"', async () => {
  const { sourceIsCapture } = await import(url('adapters/_shared/platform-registry.js'));
  assert.equal(sourceIsCapture('youtube', 'api'), false);
  assert.equal(sourceIsCapture('youtubemusic', 'api'), true);
  assert.equal(sourceIsCapture('soundcloud', 'api'), true);
  assert.equal(sourceIsCapture('youtube', 'api', 'YouTube Music'), true);
});

test('view · the ≈ on the hero figures is announced as "approximately"', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer/social/screens/music/catalog/view.js'), 'utf8');
  assert.ok((src.match(/pp-vh">approximately /g) || []).length >= 3);
});
