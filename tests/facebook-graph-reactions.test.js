'use strict';

// Verifies that facebook-graph.js fetchPagePosts:
//  1. Requests reactions.summary per type (LIKE/LOVE/HAHA/WOW/SAD/ANGRY)
//  2. Maps the counts into a reactions object on each post record
//  3. Omits the reactions field when the API does not return any reaction data
//     (additive: no breaking change for callers that don't expect reactions)

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// We test via a fetch stub. facebook-graph.js uses the global fetch function.
// We replace it to return a controlled response without hitting the network.

const fbGraphPath = path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook-graph.js');

// Build a mock Graph API response for a post with reaction counts.
function makeMockPost(overrides = {}) {
  return {
    id: 'post-1',
    created_time: '2026-01-01T00:00:00+0000',
    message: 'Hello',
    permalink_url: 'https://facebook.com/post/1',
    likes: { summary: { total_count: 10 } },
    comments: { summary: { total_count: 5 } },
    shares: { count: 2 },
    reactions_like:  { summary: { total_count: 8 } },
    reactions_love:  { summary: { total_count: 3 } },
    reactions_haha:  { summary: { total_count: 1 } },
    reactions_wow:   { summary: { total_count: 0 } },
    reactions_sad:   { summary: { total_count: 2 } },
    reactions_angry: { summary: { total_count: 0 } },
    attachments: { data: [] },
    ...overrides,
  };
}

// Stub global fetch to return predictable data.
async function withFetchStub(fn, stubImpl) {
  const original = global.fetch;
  global.fetch = stubImpl;
  try {
    return await fn();
  } finally {
    global.fetch = original;
  }
}

// Clear the module from cache so our fetch stub takes effect.
function reloadFbGraph() {
  delete require.cache[fbGraphPath];
  return require(fbGraphPath);
}

test('fetchPagePosts includes reactions field with per-type counts when API returns them', async () => {
  const mockPost = makeMockPost();
  const coreResponse = { data: [mockPost] };

  const result = await withFetchStub(async () => {
    const { fetchPagePosts } = reloadFbGraph();
    return fetchPagePosts('mypage', 'token123', 1);
  }, async (url) => {
    // Return empty insights on the batch call; core data on the first call
    if (url.includes('/posts?')) {
      return { ok: true, json: async () => coreResponse };
    }
    // Insights batch call
    return { ok: true, json: async () => ({ 'post-1': {} }) };
  });

  assert.equal(result.length, 1, 'should return 1 post');
  const post = result[0];
  assert.ok('reactions' in post, 'reactions field must be present');
  assert.equal(post.reactions.like,  8, 'LIKE count must be 8');
  assert.equal(post.reactions.love,  3, 'LOVE count must be 3');
  assert.equal(post.reactions.haha,  1, 'HAHA count must be 1');
  assert.equal(post.reactions.wow,   0, 'WOW count must be 0');
  assert.equal(post.reactions.sad,   2, 'SAD count must be 2');
  assert.equal(post.reactions.angry, 0, 'ANGRY count must be 0');
});

test('fetchPagePosts omits reactions field when API returns no reaction data', async () => {
  // Post without any reactions_* fields (older API version or missing permissions)
  const mockPost = makeMockPost({
    reactions_like:  undefined,
    reactions_love:  undefined,
    reactions_haha:  undefined,
    reactions_wow:   undefined,
    reactions_sad:   undefined,
    reactions_angry: undefined,
  });
  const coreResponse = { data: [mockPost] };

  const result = await withFetchStub(async () => {
    const { fetchPagePosts } = reloadFbGraph();
    return fetchPagePosts('mypage', 'token123', 1);
  }, async (url) => {
    if (url.includes('/posts?')) {
      return { ok: true, json: async () => coreResponse };
    }
    return { ok: true, json: async () => ({ 'post-1': {} }) };
  });

  assert.equal(result.length, 1);
  const post = result[0];
  assert.ok(!('reactions' in post), 'reactions field must be absent when API returns no reaction data');
});

test('fetchPagePosts reactions field only includes types that have numeric counts', async () => {
  // Only LOVE and SAD have valid reaction data; others are absent/non-numeric
  const mockPost = makeMockPost({
    reactions_like:  undefined,
    reactions_love:  { summary: { total_count: 5 } },
    reactions_haha:  { summary: { total_count: null } },
    reactions_wow:   undefined,
    reactions_sad:   { summary: { total_count: 2 } },
    reactions_angry: undefined,
  });
  const coreResponse = { data: [mockPost] };

  const result = await withFetchStub(async () => {
    const { fetchPagePosts } = reloadFbGraph();
    return fetchPagePosts('mypage', 'token123', 1);
  }, async (url) => {
    if (url.includes('/posts?')) {
      return { ok: true, json: async () => coreResponse };
    }
    return { ok: true, json: async () => ({}) };
  });

  const post = result[0];
  assert.ok('reactions' in post, 'reactions must be present when at least one type is numeric');
  assert.equal(post.reactions.love, 5, 'love count must be present');
  assert.equal(post.reactions.sad,  2, 'sad count must be present');
  assert.ok(!('like' in post.reactions),  'like must be absent when not numeric');
  assert.ok(!('haha' in post.reactions),  'haha must be absent when null');
  assert.ok(!('wow' in post.reactions),   'wow must be absent when not present');
  assert.ok(!('angry' in post.reactions), 'angry must be absent when not present');
});

test('fetchPagePosts core fields (likes/comments/shares) still returned alongside reactions', async () => {
  const mockPost = makeMockPost();
  const coreResponse = { data: [mockPost] };

  const result = await withFetchStub(async () => {
    const { fetchPagePosts } = reloadFbGraph();
    return fetchPagePosts('mypage', 'token123', 1);
  }, async (url) => {
    if (url.includes('/posts?')) {
      return { ok: true, json: async () => coreResponse };
    }
    return { ok: true, json: async () => ({ 'post-1': {} }) };
  });

  const post = result[0];
  assert.equal(post.likes,    10, 'likes must still be present');
  assert.equal(post.comments,  5, 'comments must still be present');
  assert.equal(post.shares,    2, 'shares must still be present');
});
