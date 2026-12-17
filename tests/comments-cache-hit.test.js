'use strict';

// Exercises the _cacheHit predicate in instagram-comments, tiktok-comments,
// and facebook-comments. Coverage:
//   - freshness boundary at CACHE_MAX_AGE_MS ± 1 ms
//   - declared count mismatch → miss
//   - length >= min(declaredCount, MAX_COMMENTS_PER_POST) → hit
//   - missing/non-array entry.comments → miss
//   - scrapedAt past 24h → miss
//   - declaredCount <= 0 / non-integer → miss
//   - non-number entry.commentCount → miss (couples with the type-check fix)

const test = require('node:test');
const assert = require('node:assert/strict');

const ig = require('../src/scrapers/instagram-comments').__test;
const tt = require('../src/scrapers/tiktok-comments').__test;
const fb = require('../src/scrapers/facebook-comments').__test;

function freshCacheFor(scraperMax, declaredCount, commentsLen = null, opts = {}) {
  const len = commentsLen ?? Math.min(declaredCount, scraperMax);
  // 'in opts' check (not ??) so explicit null/string comments overrides actually win.
  const comments = 'comments' in opts
    ? opts.comments
    : Array.from({ length: len }, (_, i) => ({
        id: String(i), user: 'u', text: 't', likes: 0, date: '', replies: 0,
      }));
  const commentCount = 'entryCount' in opts ? opts.entryCount : declaredCount;
  return {
    scrapedAt: 'scrapedAt' in opts ? opts.scrapedAt : new Date().toISOString(),
    posts: new Map([[ 'p1', { commentCount, comments } ]]),
  };
}

const SCRAPERS = [
  { name: 'instagram', mod: ig },
  { name: 'tiktok', mod: tt },
  { name: 'facebook', mod: fb },
];

for (const { name, mod } of SCRAPERS) {
  const MAX = mod.MAX_COMMENTS_PER_POST;
  const CACHE_MAX = mod.CACHE_MAX_AGE_MS;

  test(`${name}: hit when fresh and length >= min(declared, MAX)`, () => {
    const cache = freshCacheFor(MAX, 5);
    const entry = mod._cacheHit(cache, 'p1', 5);
    assert.ok(entry, 'expected cache hit');
    assert.equal(entry.commentCount, 5);
  });

  test(`${name}: hit when declared > MAX and cached length >= MAX`, () => {
    // Cached length only needs to cover the cap (MAX), not the declared count.
    const cache = freshCacheFor(MAX, MAX + 50, MAX);
    const entry = mod._cacheHit(cache, 'p1', MAX + 50);
    assert.ok(entry, `expected cache hit when length>=MAX (length=${MAX})`);
  });

  test(`${name}: miss when cached length < min(declared, MAX)`, () => {
    const cache = freshCacheFor(MAX, 5, 4);
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
  });

  test(`${name}: miss when entry.commentCount differs from declaredCount`, () => {
    const cache = freshCacheFor(MAX, 5, 5, { entryCount: 6 });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
  });

  test(`${name}: miss when entry.comments is missing or non-array`, () => {
    const cache = freshCacheFor(MAX, 5, 5, { comments: null });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
    const cache2 = freshCacheFor(MAX, 5, 5, { comments: 'not-array' });
    assert.equal(mod._cacheHit(cache2, 'p1', 5), null);
  });

  test(`${name}: miss when scrapedAt is older than CACHE_MAX_AGE_MS`, () => {
    const tooOld = new Date(Date.now() - CACHE_MAX - 1000).toISOString();
    const cache = freshCacheFor(MAX, 5, 5, { scrapedAt: tooOld });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
  });

  test(`${name}: hit at freshness boundary (just inside CACHE_MAX_AGE_MS)`, () => {
    const justInside = new Date(Date.now() - (CACHE_MAX - 5000)).toISOString();
    const cache = freshCacheFor(MAX, 5, 5, { scrapedAt: justInside });
    assert.ok(mod._cacheHit(cache, 'p1', 5));
  });

  test(`${name}: miss at freshness boundary (just outside CACHE_MAX_AGE_MS)`, () => {
    const justOutside = new Date(Date.now() - CACHE_MAX - 1).toISOString();
    const cache = freshCacheFor(MAX, 5, 5, { scrapedAt: justOutside });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
  });

  test(`${name}: miss when declaredCount <= 0`, () => {
    const cache = freshCacheFor(MAX, 5, 5);
    assert.equal(mod._cacheHit(cache, 'p1', 0), null);
    assert.equal(mod._cacheHit(cache, 'p1', -3), null);
  });

  test(`${name}: miss when declaredCount is non-integer`, () => {
    const cache = freshCacheFor(MAX, 5, 5);
    assert.equal(mod._cacheHit(cache, 'p1', 1.5), null);
    assert.equal(mod._cacheHit(cache, 'p1', '5'), null);
    assert.equal(mod._cacheHit(cache, 'p1', null), null);
    assert.equal(mod._cacheHit(cache, 'p1', undefined), null);
  });

  test(`${name}: miss when entry.commentCount is a non-number (e.g. legacy string)`, () => {
    const cache = freshCacheFor(MAX, 5, 5, { entryCount: '5' });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null,
      'string commentCount must miss before the strict-equality check');
  });

  test(`${name}: miss on malformed cache (no posts, no scrapedAt)`, () => {
    assert.equal(mod._cacheHit(null, 'p1', 5), null);
    assert.equal(mod._cacheHit({}, 'p1', 5), null);
    assert.equal(mod._cacheHit({ posts: new Map() }, 'p1', 5), null);
    assert.equal(mod._cacheHit({ scrapedAt: new Date().toISOString() }, 'p1', 5), null);
  });

  test(`${name}: miss when scrapedAt is unparseable`, () => {
    const cache = freshCacheFor(MAX, 5, 5, { scrapedAt: 'not-a-date' });
    assert.equal(mod._cacheHit(cache, 'p1', 5), null);
  });

  test(`${name}: miss when key is absent from posts map`, () => {
    const cache = freshCacheFor(MAX, 5, 5);
    assert.equal(mod._cacheHit(cache, 'missing-key', 5), null);
  });
}
