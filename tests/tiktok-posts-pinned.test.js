// Unit tests for Bug 6.2 — drop pinned TikTok posts from recent_posts.
//
// The bug surfaced as "old high-performing pinned videos appear at the top
// of the dashboard's Recent Posts list and skew avg likes/views". TikTok marks
// pinned items with `isPinnedToTop` (modern), `stats.isPinnedToTop` (nested),
// or `isPinned`/`pinnedToTop` (legacy / variant). Any of these flags must
// drop the item from the normalized output.

const { test } = require('node:test');
const assert = require('node:assert');

const { __test } = require('../src/scrapers/tiktok-posts');
const { _isPinned, _normalizeItem, _normalizeItems } = __test;

function fakeItem(overrides = {}) {
  return {
    id: 'video-1',
    stats: { diggCount: 100, commentCount: 5, playCount: 1000 },
    author: { uniqueId: 'testuser' },
    desc: 'caption',
    createTime: 1700000000,
    ...overrides,
  };
}

test('_isPinned: modern isPinnedToTop flag', () => {
  assert.equal(_isPinned({ isPinnedToTop: true }, {}), true);
  assert.equal(_isPinned({ isPinnedToTop: false }, {}), false);
  assert.equal(_isPinned({}, {}), false);
});

test('_isPinned: nested stats.isPinnedToTop', () => {
  assert.equal(_isPinned({}, { isPinnedToTop: true }), true);
});

test('_isPinned: legacy isPinned flag', () => {
  assert.equal(_isPinned({ isPinned: true }, {}), true);
});

test('_isPinned: no-prefix pinnedToTop variant', () => {
  assert.equal(_isPinned({ pinnedToTop: true }, {}), true);
});

test('_isPinned: truthy non-boolean does NOT count', () => {
  // Strictly true to avoid false positives from API responses that use
  // an integer 1 in some unrelated semantic — the goal is to be precise.
  assert.equal(_isPinned({ isPinnedToTop: 1 }, {}), false);
  assert.equal(_isPinned({ isPinnedToTop: 'yes' }, {}), false);
});

test('_normalizeItem: pinned modern flag returns null', () => {
  const item = fakeItem({ isPinnedToTop: true });
  assert.equal(_normalizeItem(item, 'testuser'), null);
});

test('_normalizeItem: pinned nested-stats flag returns null', () => {
  const item = fakeItem({ stats: { ...fakeItem().stats, isPinnedToTop: true } });
  assert.equal(_normalizeItem(item, 'testuser'), null);
});

test('_normalizeItem: legacy isPinned returns null', () => {
  const item = fakeItem({ isPinned: true });
  assert.equal(_normalizeItem(item, 'testuser'), null);
});

test('_normalizeItem: unpinned item is preserved', () => {
  const item = fakeItem();
  const result = _normalizeItem(item, 'testuser');
  assert.ok(result, 'unpinned item must normalize');
  assert.equal(result.id, 'video-1');
  assert.equal(result.likes, 100);
});

test('_normalizeItems: filters out pinned items but keeps others', () => {
  const items = [
    fakeItem({ id: 'pinned-1', isPinnedToTop: true, stats: { diggCount: 999 } }),
    fakeItem({ id: 'normal-1', stats: { diggCount: 50 } }),
    fakeItem({ id: 'pinned-2', isPinned: true }),
    fakeItem({ id: 'normal-2', stats: { diggCount: 25 } }),
  ];
  const out = _normalizeItems(items, 'testuser');
  const ids = out.map((p) => p.id);
  assert.deepEqual(ids, ['normal-1', 'normal-2']);
});

test('_normalizeItems: empty input safe', () => {
  assert.deepEqual(_normalizeItems([], 'testuser'), []);
});

test('_normalizeItems: target-username filter still works alongside pinned filter', () => {
  const items = [
    fakeItem({ id: 'mine-1', author: { uniqueId: 'me' } }),
    fakeItem({ id: 'theirs-1', author: { uniqueId: 'someoneelse' } }),
    fakeItem({ id: 'pinned-mine', author: { uniqueId: 'me' }, isPinnedToTop: true }),
  ];
  const out = _normalizeItems(items, 'me', 'me');
  const ids = out.map((p) => p.id);
  assert.deepEqual(ids, ['mine-1']);
});
