'use strict';

// Dashboard polish tests — ITEM 1 (streaming data-age chips).
//
// ITEM 1 tests:
//   - buildStreamingFreshness: oldest-platform selection for aggregate
//   - buildStreamingFreshness: stale threshold (>8 days)
//   - buildStreamingFreshness: never-captured honesty (null lastSyncedAt)
//   - Age string formatting (via formatRelativeTime reuse)
//
// ITEM 1's VIEW-half (freshness chip rendered on the dashboard's streaming KPI
// cards) and ITEM 2 in full (the new-artist onboarding checklist) RETIRED
// S4-U2 (THE HOME SWAP): screens/dashboard/view.js is deleted. Today (its
// replacement) has no KPI-card freshness chip and no onboarding checklist at
// all (an editorial movers/signals/pins layout instead) — genuinely no
// equivalent to repoint to. buildStreamingFreshness itself (the shared
// adapters/streaming-freshness.js helper) is untouched and still fully
// covered below.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadStreamingFreshness() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'streaming-freshness.js')
  );
  return { buildStreamingFreshness: mod.buildStreamingFreshness, STREAMING_STALE_MS: mod.STREAMING_STALE_MS };
}

// ─────────────────────────────────────────────────────────────────────────────
// ITEM 1: buildStreamingFreshness
// ─────────────────────────────────────────────────────────────────────────────

test('buildStreamingFreshness: null syncRaw → never-captured for both chips', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const result = buildStreamingFreshness(null);
  assert.ok(result, 'returns an object');
  assert.equal(result.spotify.ageLabel, null, 'spotify ageLabel null when no sync data');
  assert.equal(result.spotify.isStale, false, 'spotify not stale when never captured');
  assert.equal(result.aggregate.ageLabel, null, 'aggregate ageLabel null when no sync data');
  assert.equal(result.aggregate.isStale, false, 'aggregate not stale when never captured');
  assert.equal(result.aggregate.platformKey, null, 'no oldest platform key when never captured');
});

test('buildStreamingFreshness: empty platforms array → never-captured', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const result = buildStreamingFreshness({ platforms: [] });
  assert.equal(result.spotify.ageLabel, null);
  assert.equal(result.aggregate.ageLabel, null);
});

test('buildStreamingFreshness: spotify lastSyncedAt → populates spotify chip', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const recent = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
  const result = buildStreamingFreshness({
    platforms: [
      { platformKey: 'spotify', lastSyncedAt: recent, sourceOrigin: 'imported' },
    ],
  });
  assert.ok(result.spotify.ageLabel, 'spotify ageLabel populated');
  // release-18: the one Intl ladder (lib/passport-format.js fmtAgoWords).
  assert.match(result.spotify.ageLabel, /^2 hours ago$/, 'spotify ageLabel = "2 hours ago"');
  assert.equal(result.spotify.isStale, false, 'not stale within 8 days');
  assert.equal(result.spotify.sourceLabel, 'capture', 'sourceLabel = "capture"');
});

test('buildStreamingFreshness: stale threshold — >8 days → isStale = true', async () => {
  const { buildStreamingFreshness, STREAMING_STALE_MS } = await loadStreamingFreshness();
  const staleMs = STREAMING_STALE_MS + 60 * 60 * 1000; // 1h past threshold
  const staleIso = new Date(Date.now() - staleMs).toISOString();
  const result = buildStreamingFreshness({
    platforms: [
      { platformKey: 'spotify', lastSyncedAt: staleIso, sourceOrigin: 'imported' },
    ],
  });
  assert.equal(result.spotify.isStale, true, 'stale when older than 8 days');
});

test('buildStreamingFreshness: EXACTLY 8 days → not stale', async () => {
  const { buildStreamingFreshness, STREAMING_STALE_MS } = await loadStreamingFreshness();
  const exactMs = STREAMING_STALE_MS - 60 * 1000; // 1 minute before threshold
  const exactIso = new Date(Date.now() - exactMs).toISOString();
  const result = buildStreamingFreshness({
    platforms: [
      { platformKey: 'spotify', lastSyncedAt: exactIso, sourceOrigin: 'imported' },
    ],
  });
  assert.equal(result.spotify.isStale, false, 'not stale when just under 8 days');
});

test('buildStreamingFreshness: aggregate picks the OLDEST contributing platform', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const newerMs = 1 * 24 * 60 * 60 * 1000;   // 1 day ago
  const olderMs = 10 * 24 * 60 * 60 * 1000;  // 10 days ago (oldest)
  const newerIso = new Date(Date.now() - newerMs).toISOString();
  const olderIso = new Date(Date.now() - olderMs).toISOString();
  const result = buildStreamingFreshness({
    platforms: [
      { platformKey: 'spotify', lastSyncedAt: newerIso, sourceOrigin: 'imported' },
      { platformKey: 'apple',   lastSyncedAt: olderIso, sourceOrigin: 'imported' },
      { platformKey: 'amazon',  lastSyncedAt: newerIso, sourceOrigin: 'imported' },
    ],
  });
  // Aggregate should name 'apple' as the oldest platform.
  assert.equal(result.aggregate.platformKey, 'apple', 'oldest platform is apple');
  assert.ok(result.aggregate.ageLabel, 'aggregate ageLabel populated');
  assert.equal(result.aggregate.isStale, true, 'aggregate stale because oldest is >8 days');
});

test('buildStreamingFreshness: aggregate with only one platform → reports that platform', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const isoDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(); // 3 days ago
  const result = buildStreamingFreshness({
    platforms: [
      { platformKey: 'pandora', lastSyncedAt: isoDate, sourceOrigin: 'imported' },
    ],
  });
  assert.equal(result.aggregate.platformKey, 'pandora');
  assert.ok(result.aggregate.ageLabel);
  assert.equal(result.aggregate.isStale, false, 'not stale within 8 days');
});

test('buildStreamingFreshness: non-streaming platforms (pitch) are ignored by aggregate', async () => {
  const { buildStreamingFreshness } = await loadStreamingFreshness();
  const isoDate = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const result = buildStreamingFreshness({
    platforms: [
      // Only a pitch platform — no streaming platform keys.
      { platformKey: 'groover', lastSyncedAt: isoDate, sourceOrigin: 'imported' },
    ],
  });
  // Groover is not a STREAMING_PLATFORM_KEY — aggregate should find nothing.
  assert.equal(result.aggregate.ageLabel, null, 'pitch platforms ignored in aggregate');
  assert.equal(result.aggregate.platformKey, null, 'no oldest key for pitch-only');
});

