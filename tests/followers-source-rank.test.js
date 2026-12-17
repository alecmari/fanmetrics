'use strict';

// Stage 3b (3.5): followers-source quality ranking + choosePreferredEntry
// no-clobber authority, with the og:description "og_likes" proxy tier added.
//
// The pre-existing tests/analytics-entry-source-quality.test.js already covers
// the graph/exact/manual/rounded/unknown bands and the basic tie-breaks. This
// file targets the Stage 3b additions and the full cross-band no-clobber
// matrix:
//   - the new `og_likes` tier sits strictly between rounded and manual,
//   - every direction of "newer rounded must not clobber a better source",
//   - the documented regression: an `exact` value from one scrape must not be
//     replaced by a later `rounded` value from a compound platform.
//
// choosePreferredEntry(existing, incoming) RETURNS the chosen entry object
// (not a boolean) — verified against the implementation — so assertions use
// reference identity (assert.equal(chosen, existing|incoming)).

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  choosePreferredEntry,
  followersQuality,
  SOURCE_RANK,
} = require('../electron/store/shared/analytics-entry');

function entry({ source = 'rounded', posts = 0, scrapedAt = '2026-05-20T00:00:00Z', followers = 100 } = {}) {
  return {
    followers,
    followers_source: source,
    scraped_at: scrapedAt,
    recent_posts: Array.from({ length: posts }, (_, i) => ({ id: `p${i}` })),
  };
}

// --- SOURCE_RANK ordering is strict and total ---

test('SOURCE_RANK strict ordering: graph == exact > manual > og_likes > rounded > unknown', () => {
  assert.equal(SOURCE_RANK.graph, SOURCE_RANK.exact); // both API-exact integers
  assert.ok(SOURCE_RANK.exact > SOURCE_RANK.manual, 'exact > manual');
  assert.ok(SOURCE_RANK.manual > SOURCE_RANK.og_likes, 'manual > og_likes');
  assert.ok(SOURCE_RANK.og_likes > SOURCE_RANK.rounded, 'og_likes > rounded');
  assert.ok(SOURCE_RANK.rounded > SOURCE_RANK.unknown, 'rounded > unknown');
});

test('og_likes sits strictly between rounded and manual', () => {
  assert.ok(SOURCE_RANK.og_likes > SOURCE_RANK.rounded);
  assert.ok(SOURCE_RANK.og_likes < SOURCE_RANK.manual);
});

test('followersQuality maps an og_likes entry to the SOURCE_RANK.og_likes band', () => {
  assert.equal(followersQuality({ followers_source: 'og_likes' }), SOURCE_RANK.og_likes);
});

// --- No-clobber: a newer `rounded` entry never replaces a better source ---

for (const better of ['og_likes', 'manual', 'exact', 'graph']) {
  test(`newer rounded entry does NOT clobber an older ${better} entry`, () => {
    const existing = entry({ source: better, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
    const incoming = entry({ source: 'rounded', posts: 25, scrapedAt: '2026-05-25T00:00:00Z' });
    assert.equal(choosePreferredEntry(existing, incoming), existing);
  });
}

// --- og_likes directional behaviour (the Stage 3b proxy tier) ---

test('og_likes entry REPLACES an older rounded entry (better proxy than "13K")', () => {
  const existing = entry({ source: 'rounded', posts: 30, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'og_likes', posts: 0, scrapedAt: '2026-05-20T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), incoming);
});

test('og_likes entry does NOT replace a manual entry (human-typed truth wins)', () => {
  const existing = entry({ source: 'manual', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'og_likes', posts: 30, scrapedAt: '2026-05-25T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('og_likes entry does NOT replace an exact entry (true follower integer wins)', () => {
  const existing = entry({ source: 'exact', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'og_likes', posts: 30, scrapedAt: '2026-05-25T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

test('og_likes entry does NOT replace a graph entry (true follower integer wins)', () => {
  const existing = entry({ source: 'graph', posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'og_likes', posts: 30, scrapedAt: '2026-05-25T00:00:00Z' });
  assert.equal(choosePreferredEntry(existing, incoming), existing);
});

// --- manual directional behaviour ---

for (const worse of ['rounded', 'unknown', 'og_likes']) {
  test(`manual entry replaces a ${worse} entry`, () => {
    const existing = entry({ source: worse, posts: 30, scrapedAt: '2026-05-19T00:00:00Z' });
    const incoming = entry({ source: 'manual', posts: 0, scrapedAt: '2026-05-20T00:00:00Z' });
    assert.equal(choosePreferredEntry(existing, incoming), incoming);
  });
}

for (const better of ['exact', 'graph']) {
  test(`manual entry LOSES to a fresh ${better} entry (true follower integer)`, () => {
    const existing = entry({ source: 'manual', posts: 30, scrapedAt: '2026-05-19T00:00:00Z' });
    const incoming = entry({ source: better, posts: 0, scrapedAt: '2026-05-25T00:00:00Z' });
    assert.equal(choosePreferredEntry(existing, incoming), incoming);
  });
}

// --- The documented compound-platform regression (analytics-entry.js comment) ---
//
// "exact ... lost to a stale `rounded` entry from a compound TikTok platform —
//  a silent quality regression." The exact value must survive even when the
// later rounded entry is newer AND carries more posts (the conditions that
// made the regression silent).

test('exact value survives a LATER rounded entry from a compound platform (regression guard)', () => {
  const existing = entry({ source: 'exact', followers: 13659, posts: 0, scrapedAt: '2026-05-19T00:00:00Z' });
  const incoming = entry({ source: 'rounded', followers: 13000, posts: 20, scrapedAt: '2026-05-26T00:00:00Z' });
  const chosen = choosePreferredEntry(existing, incoming);
  assert.equal(chosen, existing);
  assert.equal(chosen.followers, 13659); // exact integer preserved, not the rounded 13000
});

// --- SHARED-7 (Twitch): same-day stale rounded snapshot must NOT clobber exact ---
//
// §8 criterion 7 of TRACK-B-OAUTH.md: "choosePreferredEntry keeps the API entry
// over a stale rounded same-day entry."
//
// Twitch stamps followers_source='exact' (rank 4) via the Helix
// /channels/followers .total field. If a same-day re-poll from a compound
// context arrives with followers_source='rounded' (rank 1), the existing
// exact entry must win — even when the incoming entry has a later scraped_at
// timestamp on the same calendar day and carries more posts.
//
// This is a Twitch-specific guard because Helix's .total is the canonical
// exact integer and must never be silently downgraded to a rounded value.

test('SHARED-7 (Twitch): same-day stale rounded snapshot does NOT clobber exact Helix entry', () => {
  // Simulate the Helix exact entry written by the Twitch connector earlier in the day.
  const helixEntry = entry({
    source: 'exact',
    followers: 48302,
    posts: 3,
    scrapedAt: '2026-06-11T08:00:00Z',
  });
  // Simulate a later same-day rounded entry (e.g. from a compound scrape that
  // fell back to DOM aria-label parsing).  It is newer and carries more posts —
  // the exact conditions that caused the silent regression on TikTok.
  const roundedEntry = entry({
    source: 'rounded',
    followers: 48000,
    posts: 20,
    scrapedAt: '2026-06-11T18:00:00Z',
  });
  const chosen = choosePreferredEntry(helixEntry, roundedEntry);
  assert.equal(chosen, helixEntry,
    'choosePreferredEntry must return the existing exact entry (Helix), not the incoming rounded one');
  assert.equal(chosen.followers, 48302,
    'exact Helix follower count (48302) must be preserved; rounded approximation (48000) must not win');
  assert.equal(chosen.followers_source, 'exact',
    'followers_source must remain "exact" — not downgraded to "rounded"');
});

// --- SHARED-7 (YouTube): same-day stale rounded snapshot must NOT clobber exact ---
//
// §8 criterion 7 of TRACK-B-OAUTH.md (shared criterion, per-connector): the YouTube
// Analytics connector stamps followers_source='exact' (rank 4) via
// stampAnalyticsProvenance when the channel is connected (YT-PROV-1 / YT-VAL-4).
//
// A same-day re-poll from a compound Data-API context (which uses the public
// Data API without the Analytics connector, producing a rounded/unknown followers
// count) must NOT clobber the exact Analytics entry — even when the incoming entry
// has a later scraped_at timestamp on the same calendar day and carries more posts.
//
// This is a YouTube-specific guard: the Analytics API subscriber count is the
// canonical exact integer and must never be silently downgraded to a rounded value.

test('SHARED-7 (YouTube): same-day stale rounded snapshot does NOT clobber exact Analytics entry', () => {
  // Simulate the Analytics-stamped exact entry written by the YouTube connector
  // earlier in the day (stampAnalyticsProvenance sets followers_source='exact').
  const analyticsEntry = entry({
    source: 'exact',
    followers: 142500,
    posts: 5,
    scrapedAt: '2026-06-11T06:00:00Z',
  });
  // Simulate a later same-day rounded entry (e.g. from a Data-API path that fell
  // back to displaySubscriberCount "142K" → rounded). It is newer and carries more
  // posts — the exact conditions that caused the silent regression on TikTok.
  const roundedEntry = entry({
    source: 'rounded',
    followers: 142000, // "142K" display value
    posts: 25,
    scrapedAt: '2026-06-11T20:00:00Z',
  });
  const chosen = choosePreferredEntry(analyticsEntry, roundedEntry);
  assert.equal(chosen, analyticsEntry,
    'choosePreferredEntry must return the existing exact entry (Analytics), not the incoming rounded one');
  assert.equal(chosen.followers, 142500,
    'exact Analytics subscriber count (142500) must be preserved; rounded "142K" must not win');
  assert.equal(chosen.followers_source, 'exact',
    'followers_source must remain "exact" — not downgraded to "rounded"');
});
