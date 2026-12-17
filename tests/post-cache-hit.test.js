// A1 (3.5): postCacheHit — the known-post metrics-only refresh gate.
//
// A discovered post can skip its per-post enrichment visit and reuse prior
// metrics ONLY when the injected postIndex has a fresh entry carrying at least
// one concrete metric. Anything uncertain (unknown id, no metrics, stale, no
// timestamp) returns null so the caller falls back to a full enrich — a
// genuinely-new post is never silently dropped.

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { postCacheHit, POST_CACHE_MAX_AGE_MS } = require('../src/scrapers/custom-scraper-helpers');

const nowIso = () => new Date().toISOString();
const agoIso = (ms) => new Date(Date.now() - ms).toISOString();

function index(entries) {
  const out = {};
  for (const [id, e] of Object.entries(entries)) out[id] = e;
  return out;
}

test('fresh entry with metrics is a hit', () => {
  const idx = index({ abc: { likes: 100, comments: 5, views: 2000, date: '2026-05-30', lastCaptured: nowIso() } });
  const hit = postCacheHit(idx, 'abc');
  assert.ok(hit);
  assert.equal(hit.likes, 100);
});

test('unknown id is a miss (new post → full enrich)', () => {
  const idx = index({ abc: { likes: 100, lastCaptured: nowIso() } });
  assert.equal(postCacheHit(idx, 'zzz'), null);
});

test('null/empty postIndex is a miss', () => {
  assert.equal(postCacheHit(null, 'abc'), null);
  assert.equal(postCacheHit({}, 'abc'), null);
});

test('entry with no concrete metric (all null) is a miss', () => {
  const idx = index({ abc: { likes: null, comments: null, views: null, lastCaptured: nowIso() } });
  assert.equal(postCacheHit(idx, 'abc'), null);
});

test('stale entry (older than the window) is a miss', () => {
  const idx = index({ abc: { likes: 100, lastCaptured: agoIso(POST_CACHE_MAX_AGE_MS + 60_000) } });
  assert.equal(postCacheHit(idx, 'abc'), null);
});

test('entry just inside the window is a hit', () => {
  const idx = index({ abc: { likes: 100, lastCaptured: agoIso(POST_CACHE_MAX_AGE_MS - 60_000) } });
  assert.ok(postCacheHit(idx, 'abc'));
});

test('entry with no lastCaptured timestamp is a miss', () => {
  const idx = index({ abc: { likes: 100 } });
  assert.equal(postCacheHit(idx, 'abc'), null);
});

test('numeric id coerces to string key', () => {
  const idx = index({ 12345: { views: 999, lastCaptured: nowIso() } });
  assert.ok(postCacheHit(idx, 12345));
});

test('a single concrete metric (views only) is enough', () => {
  const idx = index({ abc: { likes: null, comments: null, views: 5000, lastCaptured: nowIso() } });
  const hit = postCacheHit(idx, 'abc');
  assert.ok(hit);
  assert.equal(hit.views, 5000);
});

test('future lastCaptured (clock skew) is treated as a miss, not a hit', () => {
  const idx = index({ abc: { likes: 100, lastCaptured: new Date(Date.now() + 3600_000).toISOString() } });
  assert.equal(postCacheHit(idx, 'abc'), null);
});
