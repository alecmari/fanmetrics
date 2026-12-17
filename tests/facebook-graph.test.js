// Unit tests for src/scrapers/facebook-graph.js (Bug 6.5).
//
// The Graph helper relies on global fetch. We stub it via the
// `before`/`after` hooks of node:test so the suite is hermetic — no live
// network call.

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const path = require('path');
const modulePath = path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook-graph.js');

let mod;
let originalFetch;

function stubFetch(impl) {
  globalThis.fetch = impl;
}

before(() => {
  originalFetch = globalThis.fetch;
  // eslint-disable-next-line global-require
  delete require.cache[modulePath];
  mod = require(modulePath);
});

after(() => { globalThis.fetch = originalFetch; });

test('fetchPageFollowers: prefers followers_count, returns source=graph', async () => {
  stubFetch(async (url) => {
    assert.ok(/page-x/.test(url));
    assert.ok(/access_token=tok-123/.test(url));
    return {
      ok: true,
      status: 200,
      async json() {
        return { id: '1', name: 'Page X', followers_count: 12345, fan_count: 12000 };
      },
    };
  });
  const out = await mod.fetchPageFollowers('page-x', 'tok-123');
  assert.equal(out.followers, 12345);
  assert.equal(out.fanCount, 12000);
  assert.equal(out.name, 'Page X');
  assert.equal(out.source, 'graph');
});

test('fetchPageFollowers: falls back to fan_count when followers_count missing', async () => {
  stubFetch(async () => ({
    ok: true,
    status: 200,
    async json() { return { id: '1', name: 'P', fan_count: 999 }; },
  }));
  const out = await mod.fetchPageFollowers('p', 't');
  assert.equal(out.followers, 999);
});

test('fetchPageFollowers: throws on Graph error envelope', async () => {
  stubFetch(async () => ({
    ok: true,
    status: 200,
    async json() {
      return { error: { message: 'Invalid OAuth access token', code: 190, type: 'OAuthException' } };
    },
  }));
  await assert.rejects(
    () => mod.fetchPageFollowers('p', 'bad-token'),
    /Invalid OAuth access token/
  );
});

test('fetchPageFollowers: throws on HTTP non-2xx', async () => {
  stubFetch(async () => ({
    ok: false,
    status: 400,
    async text() { return '{"error":{"message":"bad"}}'; },
  }));
  await assert.rejects(
    () => mod.fetchPageFollowers('p', 't'),
    /HTTP 400/
  );
});

test('fetchPageFollowers: throws when both follower fields missing', async () => {
  stubFetch(async () => ({
    ok: true, status: 200, async json() { return { id: '1', name: 'P' }; },
  }));
  await assert.rejects(
    () => mod.fetchPageFollowers('p', 't'),
    /missing followers_count/
  );
});

test('fetchPageFollowers: rejects empty pageId or token early', async () => {
  await assert.rejects(() => mod.fetchPageFollowers('', 'tok'), /pageId/);
  await assert.rejects(() => mod.fetchPageFollowers('p', ''), /access token/);
});

test('fetchPagePosts: maps fields, prefers video_views over impressions (3.2: insights via separate /?ids= call)', async () => {
  // 3.2.0 (Gemini B.2) split the call into a core /posts fetch + a
  // separate /?ids=... insights batch so a missing `read_insights` scope
  // no longer crashes the whole query. The stub now serves whichever URL
  // the production code calls and returns the matching response.
  stubFetch(async (url) => {
    if (url.includes('/posts')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: [
              {
                id: '1_2',
                created_time: '2026-05-01T00:00:00+0000',
                message: 'hello',
                permalink_url: 'https://facebook.com/p/1_2',
                likes: { summary: { total_count: 50 } },
                comments: { summary: { total_count: 5 } },
                shares: { count: 1 },
              },
            ],
          };
        },
      };
    }
    // Insights batch (?ids=1_2)
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          '1_2': {
            insights: {
              data: [
                { name: 'post_impressions', values: [{ value: 1000 }] },
                { name: 'post_video_views', values: [{ value: 800 }] },
              ],
            },
          },
        };
      },
    };
  });
  const out = await mod.fetchPagePosts('p', 't', 5);
  assert.equal(out.length, 1);
  const post = out[0];
  assert.equal(post.id, '1_2');
  assert.equal(post.likes, 50);
  assert.equal(post.comments, 5);
  assert.equal(post.shares, 1);
  assert.equal(post.views, 800);
});

test('fetchPagePosts: falls back to impressions when video_views missing (3.2: separate insights call)', async () => {
  stubFetch(async (url) => {
    if (url.includes('/posts')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: [
              {
                id: '1_3',
                likes: { summary: { total_count: 10 } },
                comments: { summary: { total_count: 0 } },
              },
            ],
          };
        },
      };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          '1_3': {
            insights: { data: [{ name: 'post_impressions', values: [{ value: 500 }] }] },
          },
        };
      },
    };
  });
  const out = await mod.fetchPagePosts('p', 't');
  assert.equal(out[0].views, 500);
});

test('fetchPagePosts: throws on Graph error envelope', async () => {
  stubFetch(async () => ({
    ok: true, status: 200, async json() { return { error: { message: 'denied' } }; },
  }));
  await assert.rejects(() => mod.fetchPagePosts('p', 't'), /denied/);
});
