// Unit test for the 3.2.0 Graph API insights split — Gemini B.2.
//
// fetchPagePosts must fetch core fields first (always-allowed) and then
// best-effort fetch insights so a missing `read_insights` scope no longer
// crashes the whole call.

const { test, before, after } = require('node:test');
const assert = require('node:assert');

const path = require('path');
const modulePath = path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook-graph.js');

let mod;
let originalFetch;

before(() => {
  originalFetch = globalThis.fetch;
  delete require.cache[modulePath];
  mod = require(modulePath);
});

after(() => { globalThis.fetch = originalFetch; });

test('B.2: core fields fetched separately from insights — insights failure does not crash core', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url.includes('/posts')) {
      // Core posts succeed
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: [{
              id: 'pg_1',
              created_time: '2026-05-20T00:00:00+0000',
              message: 'hi',
              permalink_url: 'https://facebook.com/pg/posts/1',
              likes: { summary: { total_count: 50 } },
              comments: { summary: { total_count: 3 } },
              shares: { count: 1 },
            }],
          };
        },
      };
    }
    // Insights call fails with a scope error
    return {
      ok: true,
      status: 200,
      async json() {
        return { error: { message: 'Missing read_insights permission', code: 200, type: 'OAuthException' } };
      },
    };
  };
  const posts = await mod.fetchPagePosts('pg', 'token');
  // Core fields preserved
  assert.equal(posts.length, 1);
  assert.equal(posts[0].likes, 50);
  assert.equal(posts[0].comments, 3);
  assert.equal(posts[0].shares, 1);
  // Views default to 0 when insights call fails — better than crashing the
  // whole scrape.
  assert.equal(posts[0].views, 0);
  // Confirm the call pattern: core /posts call, then a separate /?ids= insights batch
  assert.ok(calls.some((u) => u.includes('/posts')));
  assert.ok(calls.some((u) => u.includes('?ids=')));
});

test('B.2: core fields request does NOT include the insights field anymore', async () => {
  let coreUrl = null;
  globalThis.fetch = async (url) => {
    coreUrl = coreUrl || url;
    return {
      ok: true,
      status: 200,
      async json() { return { data: [] }; },
    };
  };
  await mod.fetchPagePosts('pg', 'token');
  assert.ok(
    !coreUrl.includes('insights.metric'),
    'expected the core /posts URL to NOT contain insights.metric — that field belongs in a separate batch'
  );
});

test('B.2: when insights succeed, views are populated from video_views (preferred) or impressions (fallback)', async () => {
  globalThis.fetch = async (url) => {
    if (url.includes('/posts')) {
      return {
        ok: true,
        status: 200,
        async json() {
          return {
            data: [
              { id: 'pg_video', likes: { summary: { total_count: 10 } }, comments: { summary: { total_count: 0 } } },
              { id: 'pg_image', likes: { summary: { total_count: 5 } }, comments: { summary: { total_count: 0 } } },
            ],
          };
        },
      };
    }
    // Insights batch — succeeds, both posts return values
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          pg_video: {
            insights: { data: [
              { name: 'post_impressions', values: [{ value: 1000 }] },
              { name: 'post_video_views', values: [{ value: 800 }] },
            ] },
          },
          pg_image: {
            insights: { data: [
              { name: 'post_impressions', values: [{ value: 500 }] },
            ] },
          },
        };
      },
    };
  };
  const posts = await mod.fetchPagePosts('pg', 'token');
  const byId = Object.fromEntries(posts.map((p) => [p.id, p]));
  assert.equal(byId['pg_video'].views, 800);   // prefers video_views
  assert.equal(byId['pg_image'].views, 500);   // falls back to impressions
});
