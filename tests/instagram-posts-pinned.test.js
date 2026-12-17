// Unit tests for Bug 6.3 — drop pinned Instagram posts from recent_posts.
//
// Pinned can be signalled either per-node (`node.is_pinned === true` or
// `node.pinned_for_users === true`) or as a top-level `timeline_pinned_user_ids`
// list in the IG GraphQL response that the per-node objects don't carry.
// `dedupeAndFilterPosts` accepts both signals; pinned items must be dropped
// AND the surviving array must be sorted newest-first by `taken_at`.

const { test } = require('node:test');
const assert = require('node:assert');

const { __test } = require('../src/scrapers/instagram-playwright-posts');
const { _isPinned, _collectTimelinePinnedIds, dedupeAndFilterPosts, mediaNodeToPost } = __test;

function fakeNode(overrides = {}) {
  return {
    code: 'abc' + Math.random().toString(36).slice(2, 8),
    pk: String(Math.floor(Math.random() * 1e15)),
    user: { username: 'testuser' },
    like_count: 100,
    comment_count: 5,
    taken_at: 1700000000,
    media_type: 1,
    ...overrides,
  };
}

test('_isPinned: per-node is_pinned flag', () => {
  assert.equal(_isPinned({ is_pinned: true }), true);
  assert.equal(_isPinned({ is_pinned: false }), false);
});

test('_isPinned: per-node pinned_for_users flag', () => {
  assert.equal(_isPinned({ pinned_for_users: true }), true);
});

test('_isPinned: returns false on null / missing fields', () => {
  assert.equal(_isPinned(null), false);
  assert.equal(_isPinned({}), false);
  assert.equal(_isPinned({ is_pinned: 1 }), false); // strict true only
});

test('_collectTimelinePinnedIds: extracts from nested response', () => {
  const responses = [
    { data: { xdt_api__v1__feed__user_timeline_graphql_connection: { timeline_pinned_user_ids: ['111', '222'] } } },
    { user: { timeline_pinned_user_ids: ['333'] } },
    { unrelated: 'noise' },
  ];
  const ids = _collectTimelinePinnedIds(responses);
  assert.deepEqual([...ids].sort(), ['111', '222', '333']);
});

test('_collectTimelinePinnedIds: empty for no signal', () => {
  assert.equal(_collectTimelinePinnedIds([]).size, 0);
  assert.equal(_collectTimelinePinnedIds([{ foo: 'bar' }]).size, 0);
});

test('dedupeAndFilterPosts: drops per-node pinned', () => {
  const a = fakeNode({ code: 'a', is_pinned: true });
  const b = fakeNode({ code: 'b' });
  const out = dedupeAndFilterPosts([a, b], 'testuser');
  assert.deepEqual(out.map((n) => n.code), ['b']);
});

test('dedupeAndFilterPosts: drops timeline_pinned_user_ids by pk', () => {
  const pinned = fakeNode({ code: 'pinned', pk: '999' });
  const normal = fakeNode({ code: 'normal', pk: '111' });
  const out = dedupeAndFilterPosts([pinned, normal], 'testuser', new Set(['999']));
  assert.deepEqual(out.map((n) => n.code), ['normal']);
});

test('dedupeAndFilterPosts: drops timeline_pinned_user_ids by shortcode', () => {
  const pinned = fakeNode({ code: 'PINNED1' });
  const normal = fakeNode({ code: 'NORMAL1' });
  const out = dedupeAndFilterPosts([pinned, normal], 'testuser', new Set(['PINNED1']));
  assert.deepEqual(out.map((n) => n.code), ['NORMAL1']);
});

test('dedupeAndFilterPosts: sorts surviving posts by taken_at desc', () => {
  const old = fakeNode({ code: 'old', taken_at: 1600000000 });
  const newer = fakeNode({ code: 'newer', taken_at: 1700000000 });
  const newest = fakeNode({ code: 'newest', taken_at: 1750000000 });
  // Input order intentionally NOT chronological — sort must repair it.
  const out = dedupeAndFilterPosts([old, newest, newer], 'testuser');
  assert.deepEqual(out.map((n) => n.code), ['newest', 'newer', 'old']);
});

test('dedupeAndFilterPosts: missing taken_at sinks to bottom', () => {
  const dated = fakeNode({ code: 'dated', taken_at: 1700000000 });
  const undated = fakeNode({ code: 'undated', taken_at: undefined, taken_at_timestamp: undefined });
  const out = dedupeAndFilterPosts([undated, dated], 'testuser');
  assert.deepEqual(out.map((n) => n.code), ['dated', 'undated']);
});

test('dedupeAndFilterPosts: dedupes by shortcode', () => {
  const a1 = fakeNode({ code: 'X', taken_at: 1700 });
  const a2 = fakeNode({ code: 'X', taken_at: 1700 });
  const b = fakeNode({ code: 'Y' });
  const out = dedupeAndFilterPosts([a1, a2, b], 'testuser');
  assert.equal(out.length, 2);
});

test('dedupeAndFilterPosts: filters by owner username', () => {
  const mine = fakeNode({ code: 'mine', user: { username: 'me' } });
  const theirs = fakeNode({ code: 'theirs', user: { username: 'someone_else' } });
  const out = dedupeAndFilterPosts([mine, theirs], 'me');
  assert.deepEqual(out.map((n) => n.code), ['mine']);
});

test('mediaNodeToPost: surfaces isPinned flag', () => {
  const pinned = fakeNode({ is_pinned: true });
  const normal = fakeNode();
  assert.equal(mediaNodeToPost(pinned).isPinned, true);
  assert.equal(mediaNodeToPost(normal).isPinned, false);
});
