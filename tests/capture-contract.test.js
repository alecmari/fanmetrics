'use strict';

// Capture Window (3.6) — contract parity tests.
// electron/capture/contract.js is a CJS port of the envelope pieces of
// extension/shared/contract.js. These tests pin the factory shapes and the
// pitch-status normalization so the capture payloads stay byte-compatible
// with what electron/sync-import accepts from the extension.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PAYLOAD_KIND,
  PITCH_STATUS,
  PLATFORMS,
  PLATFORM_KEYS,
  isCapturePlatform,
  createStreamingPayload,
  createPitchingPayload,
  normalizePitchStatus,
  SOURCE_ORIGIN_PASSIVE,
} = require('../electron/capture/contract');

test('platform registry: all 7 capture platforms with correct kinds + start URLs', () => {
  assert.deepEqual(
    [...PLATFORM_KEYS].sort(),
    ['amazon', 'apple', 'dailyplaylists', 'groover', 'pandora', 'spotify', 'submithub'],
  );
  assert.equal(PLATFORMS.spotify.kind, 'streaming');
  assert.equal(PLATFORMS.apple.kind, 'streaming');
  assert.equal(PLATFORMS.amazon.kind, 'streaming');
  assert.equal(PLATFORMS.pandora.kind, 'streaming');
  assert.equal(PLATFORMS.groover.kind, 'pitching');
  assert.equal(PLATFORMS.submithub.kind, 'pitching');
  assert.equal(PLATFORMS.dailyplaylists.kind, 'pitching');
  // Pitching platforms are read-only — the capture window never pitches.
  assert.equal(PLATFORMS.groover.readOnly, true);
  assert.equal(PLATFORMS.submithub.readOnly, true);
  assert.equal(PLATFORMS.dailyplaylists.readOnly, true);
  // ⚠️ Amazon's live dashboard is artists.amazon.com (not amazonmusic.com).
  assert.equal(PLATFORMS.amazon.host, 'artists.amazon.com');
  assert.equal(PLATFORMS.apple.startUrl, 'https://artists.apple.com/ui/');
  assert.ok(isCapturePlatform('spotify'));
  assert.ok(!isCapturePlatform('tiktok'));
});

test('createStreamingPayload: structurally complete with all-null defaults', () => {
  const p = createStreamingPayload({ platform: 'spotify' });
  assert.equal(p.kind, PAYLOAD_KIND.STREAMING);
  assert.equal(p.platform, 'spotify');
  assert.deepEqual(p.artistRef, { id: null, url: null, name: null });
  assert.match(p.capturedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(p.geo, { countries: [], cities: [] });
  assert.deepEqual(p.sources, { playlists: [], streamSources: [] });
  assert.deepEqual(p.releases, []);
  // demographics intentionally ABSENT (not null) when not provided.
  assert.ok(!('demographics' in p), 'demographics omitted, not nulled');
  // All 9 account metrics default to null.
  assert.deepEqual(p.account, {
    followers: null, monthlyListeners: null, monthlyActiveListeners: null,
    newActiveListeners: null, superListeners: null, streams: null,
    saves: null, playlistAdds: null, streamsPerListener: null,
  });
});

test('createStreamingPayload: partial account merge keeps unset metrics null', () => {
  const p = createStreamingPayload({ account: { streams: 500 } });
  assert.equal(p.account.streams, 500);
  assert.equal(p.account.followers, null);
  assert.equal(p.account.saves, null);
});

test('createPitchingPayload: kind is always pitching, submissions default empty', () => {
  const p = createPitchingPayload({ platform: 'groover', kind: 'streaming' });
  assert.equal(p.kind, PAYLOAD_KIND.PITCHING, 'kind cannot be overridden');
  assert.deepEqual(p.submissions, []);
});

test('normalizePitchStatus parity with the extension mapping', () => {
  // Daily Playlists
  assert.equal(normalizePitchStatus('dailyplaylists', 'Declined'), PITCH_STATUS.REJECTED);
  assert.equal(normalizePitchStatus('dailyplaylists', 'Accepted'), PITCH_STATUS.ACCEPTED);
  assert.equal(normalizePitchStatus('dailyplaylists', 'Pending'), PITCH_STATUS.PENDING);
  // Groover: Share→accepted, Feedback→rejected, Expired→rejected
  assert.equal(normalizePitchStatus('groover', 'Share'), PITCH_STATUS.ACCEPTED);
  assert.equal(normalizePitchStatus('groover', 'Feedback'), PITCH_STATUS.REJECTED);
  assert.equal(normalizePitchStatus('groover', 'Expired'), PITCH_STATUS.REJECTED);
  // SubmitHub
  assert.equal(normalizePitchStatus('submithub', 'Approved'), PITCH_STATUS.ACCEPTED);
  assert.equal(normalizePitchStatus('submithub', 'Declined'), PITCH_STATUS.REJECTED);
  assert.equal(normalizePitchStatus('submithub', 'whatever'), PITCH_STATUS.PENDING);
});

test('source origin constant is "passive"', () => {
  assert.equal(SOURCE_ORIGIN_PASSIVE, 'passive');
});
