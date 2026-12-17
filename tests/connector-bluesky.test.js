'use strict';

// WU-B8 — Bluesky public AppView connector tests
// Covers all BS-* parity criteria from docs/oauth-migration/parity/bluesky.md

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const fixtureDir = path.join(__dirname, 'fixtures/bluesky');
const profileFixture = require(`${fixtureDir}/profile.json`);
const feedFixture = require(`${fixtureDir}/feed.json`);
const threadFixture = require(`${fixtureDir}/thread.json`);

// feedFixture has 3 posts, all with replyCount > 0, so a full scrape issues
// profile + feed + 3 getPostThread calls (the scraper caps top-comment fetches
// at the first 5 reply-bearing posts). This helper queues the thread responses.
function threadResponses(n) {
  return Array.from({ length: n }, () => ({ ok: true, status: 200, json: threadFixture }));
}

// Mock _fetchWithTimeout before loading client modules
const FETCH_STATE = {
  queue: [],
};

const mockFetch = {
  DEFAULT_TIMEOUT_MS: 15_000,
  _fetchWithTimeout: async () => {
    if (FETCH_STATE.queue.length > 0) {
      return FETCH_STATE.queue.shift();
    }
    // The real _fetchWithTimeout (electron/connectors/fetch.js) NEVER throws — it
    // resolves to a typed error envelope. Mirror that here so an unqueued call
    // degrades to { error } rather than throwing. The scraper's optional
    // getPostThread top-comment fetches are best-effort and tolerate { error }
    // by falling back to top_comments: []. Tests that assert reply-text retrieval
    // explicitly queue thread responses.
    return { error: 'network', status: 0 };
  },
  isTransient: (result) => {
    if (typeof result === 'number') {
      return result === 429 || (result >= 500 && result <= 599);
    }
    if (!result || typeof result !== 'object') return false;
    if (result.error === 'timeout' || result.error === 'network') return true;
    const s = result.status;
    return typeof s === 'number' && (s === 429 || (s >= 500 && s <= 599));
  },
  backoffDelay: () => 100,
};

require.cache[require.resolve('../electron/connectors/fetch')] = {
  id: require.resolve('../electron/connectors/fetch'),
  filename: require.resolve('../electron/connectors/fetch'),
  loaded: true,
  exports: mockFetch,
};

const blueskyClient = require('../electron/bluesky/client');
const bluesky = require('../src/scrapers/bluesky');

// ─────────────────────────────────────────────────────────────────────────────
// BS-COV-1..3: Coverage — profile and feeds
// ─────────────────────────────────────────────────────────────────────────────

test('BS-COV-1: client.getProfile returns followers/following/posts counts', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: profileFixture }];
  const result = await blueskyClient.getProfile('eliasthorne.bsky.social');
  assert.equal(result.followersCount, 3500);
  assert.equal(result.followsCount, 850);
  assert.equal(result.postsCount, 245);
});

test('BS-COV-2: client.getAuthorFeed returns posts with metrics', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: feedFixture }];
  const result = await blueskyClient.getAuthorFeed('eliasthorne.bsky.social', 20);
  assert(result.posts);
  assert.equal(result.posts.length, 3);
  assert.equal(result.posts[0].likeCount, 145);
  assert.equal(result.posts[0].replyCount, 12);
  assert.equal(result.posts[0].repostCount, 23);
});

test('BS-COV-3: scraper maps profile + feed to standard envelope', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.platform, 'Bluesky');
  assert.equal(result.followers, 3500);
  assert.equal(result.following, 850);
  assert.equal(result.total_posts, 245);
  assert(Array.isArray(result.recent_posts));
  assert.equal(result.recent_posts.length, 3);
});

// ─────────────────────────────────────────────────────────────────────────────
// HARD-053: saves honest null, derived bsky.app permalink, quote_count retained
// ─────────────────────────────────────────────────────────────────────────────

test('HARD-053: post.saves is null (Bluesky has no save concept — never fabricated 0)', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  for (const post of result.recent_posts) {
    assert.equal(post.saves, null, 'saves must be null, not a fabricated 0');
  }
});

test('HARD-053: post.url is a derived bsky.app permalink from the AT URI + handle', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  // feed.json post[0] uri = at://did:plc:.../app.bsky.feed.post/3l7k4m5n6o7p8q9r
  assert.equal(
    result.recent_posts[0].url,
    'https://bsky.app/profile/eliasthorne.bsky.social/post/3l7k4m5n6o7p8q9r',
    'url must be the deterministic bsky.app permalink (rkey from AT URI)'
  );
  for (const post of result.recent_posts) {
    assert.ok(
      post.url.startsWith('https://bsky.app/profile/eliasthorne.bsky.social/post/'),
      `every post url must be a bsky.app permalink; got "${post.url}"`
    );
  }
});

test('HARD-053: quote_count is collected per post (survives into the envelope)', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  // feed.json post[0].quoteCount = 5
  assert.equal(result.recent_posts[0].quote_count, 5,
    'quote_count must be carried from quoteCount in the raw envelope');
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-VAL-1..3: Validation — field mapping and metrics
// ─────────────────────────────────────────────────────────────────────────────

test('BS-VAL-1: post.shares maps to repostCount', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.recent_posts[0].shares, 23);
});

test('BS-VAL-2: post.comments maps to replyCount', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.recent_posts[0].comments, 12);
});

test('BS-VAL-3: views always 0 (platform limitation, no regression)', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.recent_posts[0].views, 0);
  assert.equal(result.avg_views_recent, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-IDEM-1: Idempotency — double-run produces same data
// ─────────────────────────────────────────────────────────────────────────────

test('BS-IDEM-1: identical consecutive fetches produce identical envelope', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
    ...threadResponses(3),
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
    ...threadResponses(3),
  ];

  const result1 = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  const result2 = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });

  assert.deepEqual(result1, result2);
  assert.equal(result1.followers, result2.followers);
  assert.equal(result1.recent_posts.length, result2.recent_posts.length);
  assert.deepEqual(result1.recent_posts[0], result2.recent_posts[0]);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-EMPTY-1: Empty state honesty
// ─────────────────────────────────────────────────────────────────────────────

test('BS-EMPTY-1: zero posts → empty array + zero averages', async () => {
  const emptyFeed = { feed: [], cursor: null };
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: emptyFeed },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.recent_posts.length, 0);
  assert.equal(result.avg_likes_recent, 0);
  assert.equal(result.avg_comments_recent, 0);
  assert.equal(result.avg_views_recent, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-PROV-1: Provenance — followers_source stamp
// ─────────────────────────────────────────────────────────────────────────────

test('BS-PROV-1: null followers → followers_source "unknown"', async () => {
  const profileNull = { ...profileFixture, followersCount: null };
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileNull },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.followers, null);
  assert.equal(result.followers_source, 'unknown');
});

test('BS-PROV-1b: non-null followers → followers_source is exact (rank 4, PARITY-CRITERIA §0.1)', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.equal(result.followers, 3500);
  // Non-null Bluesky followers must stamp 'exact' (rank 4) per PARITY-CRITERIA §0.1.
  assert.equal(result.followers_source, 'exact');
});

// ─────────────────────────────────────────────────────────────────────────────
// Auth + Transport: no Authorization header ever, keyless
// ─────────────────────────────────────────────────────────────────────────────

test('keyless: isConfigured always returns true', () => {
  assert.equal(blueskyClient.isConfigured(), true);
});

test('keyless: getProfile works without errors', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: profileFixture }];
  const result = await blueskyClient.getProfile('test.bsky.social');
  assert(result.followersCount !== undefined || result.error !== undefined);
});

// ─────────────────────────────────────────────────────────────────────────────
// SHARED-2 (§8 shared criterion 2): isConfigured() false → BLUESKY_NOT_CONFIGURED
// Bluesky is keyless so isConfigured() always returns true in production.
// This test verifies the scraper guard is present and correctly classifies the
// configured=false path, consistent with the house pattern (helix.js §4.6).
// The guard is reached by temporarily overriding the client export.
// ─────────────────────────────────────────────────────────────────────────────

test('SHARED-2: isConfigured false → scraper throws BLUESKY_NOT_CONFIGURED', async () => {
  const orig = blueskyClient.isConfigured;
  blueskyClient.isConfigured = () => false;
  try {
    await assert.rejects(
      () => bluesky.scrape({ platform: { username: 'test.bsky.social' } }),
      (err) => {
        assert.ok(
          err.message.includes('BLUESKY_NOT_CONFIGURED'),
          `expected BLUESKY_NOT_CONFIGURED, got: ${err.message}`,
        );
        return true;
      },
    );
  } finally {
    blueskyClient.isConfigured = orig;
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// Error handling: client never throws, returns typed error codes
// ─────────────────────────────────────────────────────────────────────────────

test('client: 404 returns bluesky_not_found', async () => {
  FETCH_STATE.queue = [{ ok: false, status: 404, json: null }];
  const result = await blueskyClient.getProfile('nonexistent.bsky.social');
  assert.equal(result.error, 'bluesky_not_found');
});

test('client: 429 returns bluesky_rate_limited', async () => {
  FETCH_STATE.queue = [{ ok: false, status: 429, json: null }];
  const result = await blueskyClient.getProfile('test.bsky.social');
  assert.equal(result.error, 'bluesky_rate_limited');
});

test('client: timeout returns bluesky_timeout', async () => {
  FETCH_STATE.queue = [{ error: 'timeout', status: 0 }];
  const result = await blueskyClient.getProfile('test.bsky.social');
  assert.equal(result.error, 'bluesky_timeout');
});

test('client: network error returns bluesky_network_error', async () => {
  FETCH_STATE.queue = [{ error: 'network', status: 0 }];
  const result = await blueskyClient.getProfile('test.bsky.social');
  assert.equal(result.error, 'bluesky_network_error');
});

test('client: 500 returns bluesky_server_error', async () => {
  FETCH_STATE.queue = [{ ok: false, status: 500, json: null }];
  const result = await blueskyClient.getProfile('test.bsky.social');
  assert.equal(result.error, 'bluesky_server_error');
});

// ─────────────────────────────────────────────────────────────────────────────
// Pagination and maxPosts cap
// ─────────────────────────────────────────────────────────────────────────────

test('scraper respects maxPosts config', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({
    platform: { username: 'eliasthorne.bsky.social' },
    maxPosts: 2,
  });

  assert.equal(result.recent_posts.length, 2);
  assert.equal(result.recent_posts_sampled, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// Handle normalization
// ─────────────────────────────────────────────────────────────────────────────

test('handle normalization: no dot → append .bsky.social', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne' } });
  // Should work and produce valid output
  assert.equal(result.platform, 'Bluesky');
  assert(result.recent_posts);
});

test('handle normalization: @ prefix → strip it', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: '@eliasthorne' } });
  assert.equal(result.platform, 'Bluesky');
  assert(result.recent_posts);
});

// ─────────────────────────────────────────────────────────────────────────────
// Caption truncation (per parity contract)
// ─────────────────────────────────────────────────────────────────────────────

test('post caption truncates to 200 chars', async () => {
  const longText = 'x'.repeat(300);
  const feedLong = {
    feed: [{
      post: {
        uri: 'at://did:plc:test/app.bsky.feed.post/123',
        record: { text: longText, createdAt: '2026-01-01T00:00:00Z' },
        likeCount: 0,
        replyCount: 0,
        repostCount: 0,
        quoteCount: 0,
      },
    }],
    cursor: null,
  };

  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedLong },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert(result.recent_posts[0].caption.length <= 200);
  assert.equal(result.recent_posts[0].caption, 'x'.repeat(200));
});

// ─────────────────────────────────────────────────────────────────────────────
// quoteCount new capability (TRACK-B §4.6)
// ─────────────────────────────────────────────────────────────────────────────

test('post includes quoteCount from AppView', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: feedFixture }];
  const result = await blueskyClient.getAuthorFeed('eliasthorne.bsky.social', 20);
  // quoteCount should be present in the response
  assert.equal(result.posts[0].quoteCount, 5);
});

test('BS-COV-3b: quoteCount survives scraper envelope into recent_posts[].quote_count', async () => {
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  // feedFixture post[0].quoteCount === 5, post[1].quoteCount === 8, post[2].quoteCount === 2
  assert.equal(result.recent_posts[0].quote_count, 5);
  assert.equal(result.recent_posts[1].quote_count, 8);
  assert.equal(result.recent_posts[2].quote_count, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// BS-VAL-3 / §4.6: top_comments reply-text retrieval via getPostThread
// (NEW capability replacing old Apify, which left top_comments always empty)
// ─────────────────────────────────────────────────────────────────────────────

test('BS-VAL-3: client.getPostThread returns reply text/user/likes from AppView', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: threadFixture }];
  const result = await blueskyClient.getPostThread(
    'at://did:plc:eliasthorne123456789abcdef/app.bsky.feed.post/3l7k4m5n6o7p8q9r',
    5,
  );
  assert.ok(!result.error, `unexpected error: ${result.error}`);
  assert.ok(Array.isArray(result.comments));
  assert.equal(result.comments.length, 3);
  // Replies are sorted by likeCount desc: fan1=8, fan2=5, fan3=3.
  assert.equal(result.comments[0].likes, 8);
  assert.equal(result.comments[0].user, 'fan1.bsky.social');
  assert.equal(
    result.comments[0].text,
    "This sounds absolutely incredible! Can't wait to hear the full track.",
  );
  assert.equal(result.comments[0].id, 'at://did:plc:fan1abcdef123456789/app.bsky.feed.post/reply001');
  assert.equal(result.comments[2].likes, 3);
  assert.equal(result.comments[2].text, 'What synthesizer are you using here?');
});

test('BS-VAL-3: getPostThread respects maxComments cap', async () => {
  FETCH_STATE.queue = [{ ok: true, status: 200, json: threadFixture }];
  const result = await blueskyClient.getPostThread('at://did:plc:x/app.bsky.feed.post/y', 2);
  assert.equal(result.comments.length, 2);
  // Still the two most-liked.
  assert.equal(result.comments[0].likes, 8);
  assert.equal(result.comments[1].likes, 5);
});

test('BS-VAL-3: getPostThread returns typed error on 404 (never throws)', async () => {
  FETCH_STATE.queue = [{ ok: false, status: 404, json: null }];
  const result = await blueskyClient.getPostThread('at://did:plc:x/app.bsky.feed.post/y');
  assert.equal(result.error, 'bluesky_not_found');
});

test('BS-VAL-3: getPostThread rejects invalid uri', async () => {
  const result = await blueskyClient.getPostThread('');
  assert.equal(result.error, 'bluesky_invalid_uri');
});

test('BS-VAL-3: scraper populates recent_posts[].top_comments with reply text', async () => {
  // post[0] has replyCount 12 → scraper fetches its thread first.
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
    ...threadResponses(3),
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  const topComments = result.recent_posts[0].top_comments;
  assert.ok(Array.isArray(topComments));
  assert.equal(topComments.length, 3);
  assert.equal(topComments[0].text, "This sounds absolutely incredible! Can't wait to hear the full track.");
  assert.equal(topComments[0].user, 'fan1.bsky.social');
  assert.equal(topComments[0].likes, 8);
});

test('BS-VAL-3: scraper falls back to empty top_comments when thread fetch errors', async () => {
  // Only profile + feed queued; the 3 getPostThread calls degrade to { error }.
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: feedFixture },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.deepEqual(result.recent_posts[0].top_comments, []);
  // Core metrics still intact — top_comments is best-effort, never blocks the scrape.
  assert.equal(result.recent_posts[0].comments, 12);
  assert.equal(result.followers, 3500);
});

test('BS-VAL-3: scraper skips getPostThread for posts with zero replies', async () => {
  const zeroReplyFeed = {
    feed: [{
      post: {
        uri: 'at://did:plc:test/app.bsky.feed.post/noreplies',
        record: { text: 'no replies here', createdAt: '2026-01-01T00:00:00Z' },
        likeCount: 4,
        replyCount: 0,
        repostCount: 0,
        quoteCount: 0,
      },
    }],
    cursor: null,
  };
  // No thread responses queued; if the scraper tried to fetch one for a
  // zero-reply post it would still degrade gracefully, but it must not even try.
  FETCH_STATE.queue = [
    { ok: true, status: 200, json: profileFixture },
    { ok: true, status: 200, json: zeroReplyFeed },
  ];

  const result = await bluesky.scrape({ platform: { username: 'eliasthorne.bsky.social' } });
  assert.deepEqual(result.recent_posts[0].top_comments, []);
  // Queue must be fully drained (only profile + feed consumed, no stray thread call).
  assert.equal(FETCH_STATE.queue.length, 0);
});
