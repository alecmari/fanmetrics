'use strict';

// Verifies the zero-skip guard in IG, TT, FB. The previous one-line
// "if commentCount === 0 then skip" was relaxed because a post can have 0
// declared comments AND look broken (no likes/views) — symptomatic of a
// failed extraction. The guard refetches in that case rather than caching
// a permanent gap.
//
//   IG/TT:  zero_skip is suppressed when (likes === 0 AND views === 0)
//   FB:     zero_skip requires (likes > 0); no views field on FB cached posts.

const test = require('node:test');
const assert = require('node:assert/strict');

const ig = require('../src/scrapers/instagram-comments').__test;
const tt = require('../src/scrapers/tiktok-comments').__test;
const fb = require('../src/scrapers/facebook-comments').__test;

function fakeIgEnv() {
  return {
    context: { cookies: async () => [{ name: 'sessionid', value: 'x' }] },
    page: { url: () => 'https://www.instagram.com/test/' },
    overrides: {
      _ensureInstagramOrigin: async () => {},
      _delay: async () => {},
    },
  };
}

function fakeTtEnv() {
  return {
    // Single-worker mode: no context.newPage so concurrency clamps to 1.
    // That keeps the test deterministic about which page _fetchCommentsForVideo gets.
    context: null,
    page: { close: async () => {} },
    overrides: {
      _preflightSession: async () => {},
    },
  };
}

async function runIg(posts, overrides) {
  const env = fakeIgEnv();
  return ig._scrapeCommentsInner(
    env.context, env.page, 'tester', posts.length,
    () => {}, posts, null, null,
    { ...env.overrides, ...overrides },
  );
}

async function runTt(posts, overrides) {
  const env = fakeTtEnv();
  return tt._scrapeCommentsInner(
    env.context, env.page, 'tester', posts.length,
    () => {}, posts, null, null,
    { ...env.overrides, ...overrides },
  );
}

async function runFb(posts, overrides) {
  return fb._scrapeCommentsInner(
    {}, { /* unused */ }, 'page', posts.length,
    null, () => {}, posts, null,
    { _skipSessionCheck: true, ...overrides },
  );
}

// ────────────────────────────────────────────────────────────────────
// Instagram
// ────────────────────────────────────────────────────────────────────

test('IG: zero commentCount + zero likes + zero views → fetch IS called (missing-data refetch)', async () => {
  const calls = [];
  const post = { shortcode: 'a1', commentCount: 0, likes: 0, views: 0 };
  await runIg([post], {
    _fetchAllComments: async (_p, sc) => {
      calls.push(sc);
      return { comments: [], error: null };
    },
  });
  assert.deepEqual(calls, ['a1'], 'fetch should be called when post looks broken');
});

test('IG: zero commentCount + nonzero likes → fetch NOT called (clean skip)', async () => {
  const calls = [];
  const post = { shortcode: 'a1', commentCount: 0, likes: 5, views: 0 };
  const result = await runIg([post], {
    _fetchAllComments: async (_p, sc) => {
      calls.push(sc);
      return { comments: [], error: null };
    },
  });
  assert.equal(calls.length, 0);
  assert.equal(result.posts[0].skipped_reason, 'zero_commentCount');
});

// IG's cached-posts normalizer (_normalizeCachedPost) does NOT preserve a
// `views` field. So in practice the looksMissing heuristic only ever sees
// post.likes for cached-post inputs — the `(post.views ?? 0) === 0` branch
// is dead code on this path. Document the actual behavior; Phase 2 flagged
// the latent issue as 2.6.1.
test('IG: zero commentCount + nonzero views (caller-supplied) — fetch IS called (views stripped by normalize)', async () => {
  const calls = [];
  const post = { shortcode: 'a1', commentCount: 0, likes: 0, views: 12 };
  await runIg([post], {
    _fetchAllComments: async (_p, sc) => { calls.push(sc); return { comments: [], error: null }; },
  });
  assert.equal(calls.length, 1,
    'normalize strips views, so looksMissing depends only on likes — fetch still runs');
});

// ────────────────────────────────────────────────────────────────────
// TikTok
// ────────────────────────────────────────────────────────────────────

test('TT: zero comments + zero likes + zero views → fetch IS called', async () => {
  const calls = [];
  const post = { id: 'v1', comments: 0, likes: 0, views: 0 };
  await runTt([post], {
    _fetchCommentsForVideo: async (_p, vid) => {
      calls.push(vid);
      return { comments: [], error: null, structural: false };
    },
  });
  assert.deepEqual(calls, ['v1']);
});

test('TT: zero comments + nonzero likes → fetch NOT called', async () => {
  const calls = [];
  const post = { id: 'v1', comments: 0, likes: 5, views: 0 };
  const result = await runTt([post], {
    _fetchCommentsForVideo: async (_p, vid) => { calls.push(vid); return { comments: [], error: null, structural: false }; },
  });
  assert.equal(calls.length, 0);
  assert.equal(result.posts[0].skipped_reason, 'zero_commentCount');
});

// Same as the IG case above: TT's cached-posts mapping strips views, so the
// fetch is still called even when caller supplies views > 0. Documents the
// real behavior; Phase 2 2.6.1 captures the latent issue.
test('TT: zero comments + nonzero views (caller-supplied) — fetch IS called (views stripped by mapping)', async () => {
  const calls = [];
  const post = { id: 'v1', comments: 0, likes: 0, views: 99 };
  await runTt([post], {
    _fetchCommentsForVideo: async (_p, vid) => { calls.push(vid); return { comments: [], error: null, structural: false }; },
  });
  assert.equal(calls.length, 1,
    'TT cached-posts mapping strips views — looksMissing reduces to likes-only');
});

// ────────────────────────────────────────────────────────────────────
// Facebook (no views field)
// ────────────────────────────────────────────────────────────────────

test('FB: zero comments + zero likes → fetch IS called (FB has no views, so 0-likes means broken)', async () => {
  const calls = [];
  const post = { id: 'f1', url: 'https://facebook.com/p/f1', comments: 0, likes: 0 };
  await runFb([post], {
    _fetchCommentsForPost: async (_p, url) => {
      calls.push(url);
      return [];
    },
  });
  assert.deepEqual(calls, ['https://facebook.com/p/f1']);
});

test('FB: zero comments + nonzero likes → fetch NOT called', async () => {
  const calls = [];
  const post = { id: 'f1', url: 'https://facebook.com/p/f1', comments: 0, likes: 3 };
  const result = await runFb([post], {
    _fetchCommentsForPost: async (_p, url) => { calls.push(url); return []; },
  });
  assert.equal(calls.length, 0);
  assert.equal(result.posts[0].skipped_reason, 'zero_commentCount');
});

// Sanity: nonzero commentCount always fetches
test('IG: nonzero commentCount always fetches regardless of likes/views', async () => {
  const calls = [];
  const post = { shortcode: 'a1', commentCount: 7, likes: 0, views: 0 };
  await runIg([post], {
    _fetchAllComments: async (_p, sc) => { calls.push(sc); return { comments: [], error: null }; },
  });
  assert.equal(calls.length, 1);
});
