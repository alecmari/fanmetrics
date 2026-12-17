'use strict';

// Regression: facebook-comments used to only read config.platform.pageId
// and threw "page identifier is required" for any account that only set
// the FB username. The fix normalizes to `(pageId || username).trim()`.
//
// We stub the Playwright browser factory so we can observe whether the
// guard was passed and which identifier reached createContext.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// Stub facebook-browser.createContext before requiring facebook-comments.
// The stub throws a sentinel so we know exactly how far execution got —
// past the guard means the username fallback fired correctly.
const stubPath = path.resolve(__dirname, '..', 'electron', 'facebook-browser.js');
let _lastCall = null;
require.cache[stubPath] = {
  id: stubPath,
  filename: stubPath,
  loaded: true,
  exports: {
    createContext: async (pageId, _userData, _opts) => {
      _lastCall = { pageId };
      throw new Error('__TEST_STUB_CREATE_CONTEXT__');
    },
  },
};

const { scrapeComments } = require('../src/scrapers/facebook-comments');

test('scrapeComments throws the guard error when both pageId and username are empty', async () => {
  _lastCall = null;
  await assert.rejects(
    scrapeComments({ platform: { pageId: '', username: '' }, userDataPath: '/tmp/fb' }),
    /page identifier is required/,
  );
  assert.equal(_lastCall, null, 'guard should short-circuit before createContext');
});

test('scrapeComments falls back to username when pageId is missing', async () => {
  _lastCall = null;
  await assert.rejects(
    scrapeComments({ platform: { username: 'artist_handle' }, userDataPath: '/tmp/fb' }),
    /__TEST_STUB_CREATE_CONTEXT__/,
  );
  assert.ok(_lastCall, 'createContext should have been called');
  assert.equal(_lastCall.pageId, 'artist_handle');
});

test('scrapeComments prefers pageId when both are set', async () => {
  _lastCall = null;
  await assert.rejects(
    scrapeComments({ platform: { pageId: 'MyPage', username: 'other_handle' }, userDataPath: '/tmp/fb' }),
    /__TEST_STUB_CREATE_CONTEXT__/,
  );
  assert.equal(_lastCall.pageId, 'MyPage');
});

test('scrapeComments trims whitespace-only identifiers before dispatching', async () => {
  _lastCall = null;
  await assert.rejects(
    scrapeComments({ platform: { pageId: '   ', username: '' }, userDataPath: '/tmp/fb' }),
    /page identifier is required/,
  );
  assert.equal(_lastCall, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// DEEP-007: comment ids must be scoped to their post so two posts' comments
// with the same content-hash can never collide on the (platform_key, id,
// external_post_id) UNIQUE. The id derivation is
// `fb_c_${sha1(postUrl)[:10]}_${sha1(user\0text)[:16]}`.
//
// ST-12 (1.0.2 register): the SECOND component used to be the ordinal
// insertion index (`allComments.size`) — DOM discovery order, unstable across
// re-scrapes — so the same ordinal could silently overwrite an unrelated
// comment's stored text on a later scrape (47 of 96 live FB comment ids
// carried more than one distinct text across captures). It is now a hash of
// the comment's own (user, text) content, so re-derivation is content-keyed,
// not position-keyed. See tests/facebook-comments-identity.test.js for the
// dedicated ST-12 regression coverage.
// ─────────────────────────────────────────────────────────────────────────────
const { __test } = require('../src/scrapers/facebook-comments');

test('DEEP-007: comment ids for the same content from different posts do not collide', () => {
  const urlA = 'https://www.facebook.com/artist/posts/pfbidAAAAAAA';
  const urlB = 'https://www.facebook.com/artist/posts/pfbidBBBBBBB';
  const hashA = __test._postHash(urlA);
  const hashB = __test._postHash(urlB);

  assert.notEqual(hashA, hashB, 'distinct post URLs must hash to distinct namespaces');

  // Simulate two posts that happen to share the exact same 3 comments
  // (the collision case DEEP-007 exists to prevent).
  const comments = [
    ['Jane Doe', 'Great song!'],
    ['John Fan', 'Love this one'],
    ['Ana', 'brilliant track'],
  ];
  const idsA = comments.map(([u, t]) => __test._deriveCommentId(hashA, u, t));
  const idsB = comments.map(([u, t]) => __test._deriveCommentId(hashB, u, t));

  const overlap = idsA.filter((id) => idsB.includes(id));
  assert.deepEqual(overlap, [], 'no comment id may appear in both posts');

  // Total distinct ids == sum of per-post counts (nothing dropped by collision).
  const all = new Set([...idsA, ...idsB]);
  assert.equal(all.size, idsA.length + idsB.length,
    'every comment from every post must survive with a unique id');
});

test('DEEP-007: comment id is post-scoped and content-stable (deterministic)', () => {
  const url = 'https://www.facebook.com/artist/posts/pfbidZZZ';
  const h = __test._postHash(url);
  // Same post + same (user, text) → same id across re-scrapes (idempotent upsert key).
  assert.equal(
    __test._deriveCommentId(h, 'Jane Doe', 'Great song!'),
    __test._deriveCommentId(h, 'Jane Doe', 'Great song!'),
  );
  // Id carries the post namespace, not a bare global counter.
  assert.match(__test._deriveCommentId(h, 'Jane Doe', 'Great song!'), new RegExp(`^fb_c_${h}_[0-9a-f]{16}$`));
});
