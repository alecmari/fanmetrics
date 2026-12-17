// A2 (3.5): TikTok post ownership must be POSITIVE.
//
// The old guard accepted a captured /api/post/item_list/ response as long as
// NO item carried a mismatching uniqueId — so an all-unknown-author feed
// (TikTok's suggested / related-creator carousel rendered on a profile page)
// was attributed to the target, inflating views/likes/comments for accounts
// like mrsynthman / eliasthorneiii. The tightened guard requires at least one
// item to positively match the target (by uniqueId or secUid), unless the
// request URL itself is secUid-scoped.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { __test } = require('../src/scrapers/tiktok-posts');
const { _isOwnedByTarget, _ownershipOf, _normalizeItems, _extractFromCaptures } = __test;

function item({ uniqueId, secUid, id = 'v1', diggCount = 10 } = {}) {
  const author = {};
  if (uniqueId !== undefined) author.uniqueId = uniqueId;
  if (secUid !== undefined) author.secUid = secUid;
  return { id, author, stats: { diggCount, commentCount: 1, playCount: 100 }, desc: 'x', createTime: 1700000000 };
}

const NON_SCOPED = 'https://www.tiktok.com/api/post/item_list/?count=30';

test('accepts a response where every item matches the target uniqueId', () => {
  const items = [item({ uniqueId: 'target', id: 'a' }), item({ uniqueId: 'target', id: 'b' })];
  assert.equal(_isOwnedByTarget(NON_SCOPED, items, 'target', null), true);
});

test('REJECTS an all-unknown-author feed (no positive match)', () => {
  const items = [item({ id: 'a' }), item({ id: 'b' })]; // no author.uniqueId
  assert.equal(_isOwnedByTarget(NON_SCOPED, items, 'target', null), false);
});

test('REJECTS a feed that contains a mismatching author', () => {
  const items = [item({ uniqueId: 'target', id: 'a' }), item({ uniqueId: 'someoneelse', id: 'b' })];
  assert.equal(_isOwnedByTarget(NON_SCOPED, items, 'target', null), false);
});

test('accepts when ownership is proven by secUid in the request URL even if items lack author', () => {
  const url = 'https://www.tiktok.com/api/post/item_list/?secUid=SEC123&count=30';
  const items = [item({ id: 'a' }), item({ id: 'b' })];
  const decision = _ownershipOf(url, items, 'target', 'SEC123');
  assert.equal(decision.owned, true);
  assert.equal(decision.urlScoped, true);
});

test('positive match by author.secUid is accepted', () => {
  const items = [item({ secUid: 'SEC123', id: 'a' })];
  assert.equal(_isOwnedByTarget(NON_SCOPED, items, 'target', 'SEC123'), true);
});

test('_normalizeItems with requireAuthorMatch drops unknown-author items', () => {
  const items = [
    item({ uniqueId: 'target', id: 'mine' }),
    item({ id: 'unknown' }), // no author
  ];
  const out = _normalizeItems(items, 'target', {
    targetUsername: 'target',
    targetSecUid: null,
    requireAuthorMatch: true,
  });
  assert.deepEqual(out.map((p) => p.id), ['mine']);
});

test('_extractFromCaptures rejects a non-scoped all-unknown-author capture (no inflation)', () => {
  const captures = [{
    url: NON_SCOPED,
    json: { itemList: [item({ id: 'a', diggCount: 9999 }), item({ id: 'b', diggCount: 8888 })], cursor: 5 },
  }];
  const result = _extractFromCaptures(captures, 'target', null);
  assert.deepEqual(result.posts, []);
});

test('_extractFromCaptures accepts a secUid-scoped capture and keeps its items', () => {
  const captures = [{
    url: 'https://www.tiktok.com/api/post/item_list/?secUid=SEC123',
    json: { itemList: [item({ id: 'a' }), item({ id: 'b' })], cursor: 7 },
  }];
  const result = _extractFromCaptures(captures, 'target', 'SEC123');
  assert.deepEqual(result.posts.map((p) => p.id).sort(), ['a', 'b']);
  assert.equal(result.cursor, 7);
});
