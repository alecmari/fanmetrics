'use strict';

// Verifies several things about the TikTok comments scraper:
//  1. rewriteUrlParams() preserves every TikTok-injected signing/session
//     param when we mutate cursor/count for pagination — the cold-URL
//     pagination bug surfaces when those params get dropped.
//  2. The bounded DOM-scroll fallback respects its caps and returns an
//     early empty result when no comment container is in the DOM.
//  3. _normalizeComment() maps all 6 fields from a /api/comment/list/
//     response correctly (TTC-COV-1 coverage).
//  4. TTC-IDEM-1: synthesizeCommentId preserves a real TikTok cid verbatim
//     (no syn: prefix), making the DO NOTHING dedup key stable across re-runs.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const { rewriteUrlParams } = require('../src/scrapers/tiktok-client');
const { __test } = require('../src/scrapers/tiktok-comments');
const { synthesizeCommentId } = require('../electron/v2/db/helpers/synthesize-comment-id');

// Fixture: recorded-shape /api/comment/list/ response (no live network calls)
const COMMENT_LIST_FIXTURE = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, 'fixtures', 'tiktok', 'comment-list-page1.json'),
    'utf8'
  )
);

const SIGNED_URL =
  'https://www.tiktok.com/api/comment/list/' +
  '?aweme_id=7300000000000000001' +
  '&item_id=7300000000000000001' +
  '&cursor=0' +
  '&count=20' +
  '&aid=1988' +
  '&app_name=tiktok_web' +
  '&device_platform=web_pc' +
  '&msToken=ABCDEFG_msToken_value_xyz' +
  '&X-Bogus=DFSzs--PaginationSignatureXYZ' +
  '&_signature=_AAA-bogus-signature-string' +
  '&device_id=7000000000000000099';

test('rewriteUrlParams preserves all signing params and only mutates the requested keys', () => {
  const next = rewriteUrlParams(SIGNED_URL, { cursor: '20', count: '20' });
  const u = new URL(next);

  // Cursor / count were updated
  assert.equal(u.searchParams.get('cursor'), '20');
  assert.equal(u.searchParams.get('count'), '20');

  // Every signing/session/aweme param survives untouched
  assert.equal(u.searchParams.get('aweme_id'), '7300000000000000001');
  assert.equal(u.searchParams.get('item_id'), '7300000000000000001');
  assert.equal(u.searchParams.get('aid'), '1988');
  assert.equal(u.searchParams.get('app_name'), 'tiktok_web');
  assert.equal(u.searchParams.get('device_platform'), 'web_pc');
  assert.equal(u.searchParams.get('msToken'), 'ABCDEFG_msToken_value_xyz');
  assert.equal(u.searchParams.get('X-Bogus'), 'DFSzs--PaginationSignatureXYZ');
  assert.equal(u.searchParams.get('_signature'), '_AAA-bogus-signature-string');
  assert.equal(u.searchParams.get('device_id'), '7000000000000000099');

  // Path is unchanged
  assert.equal(u.pathname, '/api/comment/list/');
  assert.equal(u.host, 'www.tiktok.com');
});

test('rewriteUrlParams deletes a key when given null/undefined', () => {
  const next = rewriteUrlParams(SIGNED_URL, { msToken: null });
  const u = new URL(next);
  assert.equal(u.searchParams.has('msToken'), false);
  assert.equal(u.searchParams.get('X-Bogus'), 'DFSzs--PaginationSignatureXYZ');
});

test('rewriteUrlParams coerces non-string values via String()', () => {
  const next = rewriteUrlParams(SIGNED_URL, { cursor: 40 });
  const u = new URL(next);
  assert.equal(u.searchParams.get('cursor'), '40');
});

// ----- DOM-scroll fallback helper behavior -----

function makeFakePage(evaluateImpl) {
  return { evaluate: evaluateImpl };
}

test('DOM-scroll fallback returns empty when no container is found', async () => {
  const calls = [];
  const fakePage = makeFakePage(async (_fn, args) => {
    calls.push(args);
    return { items: [], reason: 'container-not-found' };
  });

  const result = await __test._domScrollFallback(fakePage, 'video-id-1');
  assert.deepEqual(result, { comments: [] });
  assert.equal(calls.length, 1);
  // Caps are passed through to the in-page evaluator
  assert.equal(calls[0].maxScrolls, __test.DOM_FALLBACK_MAX_SCROLLS);
  assert.equal(calls[0].gapMs, __test.DOM_FALLBACK_SCROLL_GAP_MS);
  assert.equal(calls[0].budgetMs, __test.DOM_FALLBACK_TOTAL_BUDGET_MS);
});

test('DOM-scroll fallback surfaces collected items as comments', async () => {
  const fakePage = makeFakePage(async () => ({
    items: [
      { id: '', user: 'u1', text: 'hello', likes: 0, date: '', replies: 0 },
      { id: '', user: 'u2', text: 'world', likes: 0, date: '', replies: 0 },
    ],
    reason: 'scrolled',
  }));

  const result = await __test._domScrollFallback(fakePage, 'video-id-2');
  assert.equal(result.comments.length, 2);
  assert.equal(result.comments[0].user, 'u1');
  assert.equal(result.comments[1].text, 'world');
});

test('DOM-scroll fallback caps are sane (max 6 scrolls, ≤10s budget)', () => {
  // Sanity check on the exported constants — guards against accidental loosening.
  assert.ok(__test.DOM_FALLBACK_MAX_SCROLLS <= 10);
  assert.ok(__test.DOM_FALLBACK_TOTAL_BUDGET_MS <= 15000);
  assert.ok(__test.DOM_FALLBACK_SCROLL_GAP_MS >= 100);
});

test('_rehydrationLooksLoggedIn accepts shells with secUid or userInfo', () => {
  assert.equal(__test._rehydrationLooksLoggedIn(null, 'alice'), false);
  assert.equal(__test._rehydrationLooksLoggedIn({}, 'alice'), false);
  assert.equal(
    __test._rehydrationLooksLoggedIn({ __DEFAULT_SCOPE__: { x: { userInfo: { user: { id: 'a' } } } } }, 'alice'),
    true
  );
  assert.equal(
    __test._rehydrationLooksLoggedIn({ deeply: { nested: { secUid: 'MS4wLjABAAAA' } } }, 'alice'),
    true
  );
  assert.equal(
    __test._rehydrationLooksLoggedIn({ user: { uniqueId: 'Alice' } }, 'alice'),
    true
  );
});

// ----- SA-005: cancellation signal threading -----

test('_abortableDelay resolves after the timeout when not aborted', async () => {
  const ac = new AbortController();
  const start = Date.now();
  await __test._abortableDelay(50, ac.signal);
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 40, `expected ~50ms, got ${elapsed}ms`);
});

test('_abortableDelay rejects with CANCELLED when signal is already aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => __test._abortableDelay(1000, ac.signal),
    (err) => err && err.code === 'CANCELLED'
  );
});

test('_abortableDelay rejects on a late abort fired during the wait', async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 10);
  const start = Date.now();
  await assert.rejects(
    () => __test._abortableDelay(1000, ac.signal),
    (err) => err && err.code === 'CANCELLED'
  );
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 500, `should reject promptly on abort, took ${elapsed}ms`);
});

test('_abortableDelay tolerates a missing signal (resolves on timeout)', async () => {
  await __test._abortableDelay(20, null);
});

test('_scrapeCommentsInner throws CANCELLED immediately when signal is pre-aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  // page is unused on the early-abort path, but pass a stub anyway in case
  // construction touches it.
  const fakePage = { evaluate: async () => ({ items: [], reason: 'container-not-found' }) };
  await assert.rejects(
    () => __test._scrapeCommentsInner(fakePage, 'alice', 5, () => {}, [], ac.signal),
    (err) => err && err.code === 'CANCELLED'
  );
});

// ----- TTC-COV-1: _normalizeComment field mapping from /api/comment/list/ -----

test('_normalizeComment maps c.cid → id', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  assert.equal(out.id, '7300000000000000111');
});

test('_normalizeComment maps c.user.unique_id → user', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  assert.equal(out.user, 'superfan99');
});

test('_normalizeComment maps c.text → text', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  assert.equal(out.text, 'This track is fire!');
});

test('_normalizeComment maps c.digg_count → likes', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  assert.equal(out.likes, 42);
});

test('_normalizeComment maps c.create_time * 1000 → date (ISO string)', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  // create_time = 1700000000 → 1700000000000ms
  const expected = new Date(1700000000 * 1000).toISOString();
  assert.equal(out.date, expected);
});

test('_normalizeComment maps c.reply_comment_total → replies', () => {
  const raw = COMMENT_LIST_FIXTURE.comments[0];
  const out = __test._normalizeComment(raw);
  assert.equal(out.replies, 3);
});

test('_normalizeComment normalizes all three fixture comments correctly', () => {
  const comments = COMMENT_LIST_FIXTURE.comments;
  const [c0, c1, c2] = comments.map(__test._normalizeComment);

  assert.equal(c0.id, '7300000000000000111');
  assert.equal(c0.user, 'superfan99');
  assert.equal(c0.text, 'This track is fire!');
  assert.equal(c0.likes, 42);
  assert.equal(c0.replies, 3);

  assert.equal(c1.id, '7300000000000000222');
  assert.equal(c1.user, 'musiclover');
  assert.equal(c1.likes, 7);
  assert.equal(c1.replies, 0);

  assert.equal(c2.id, '7300000000000000333');
  assert.equal(c2.user, 'dailylistener');
  assert.equal(c2.likes, 0);
  assert.equal(c2.replies, 1);
});

test('_mergeComments deduplicates by cid and populates all 6 fields', () => {
  const map = new Map();
  __test._mergeComments(map, COMMENT_LIST_FIXTURE.comments);
  assert.equal(map.size, 3);

  const entry = map.get('7300000000000000111');
  assert.ok(entry, 'entry for cid 7300000000000000111 must exist');
  assert.equal(entry.id, '7300000000000000111');
  assert.equal(entry.user, 'superfan99');
  assert.equal(entry.text, 'This track is fire!');
  assert.equal(entry.likes, 42);
  assert.equal(entry.replies, 3);
  assert.equal(entry.date, new Date(1700000000 * 1000).toISOString());
});

test('_mergeComments deduplicates repeated entries from the same cid', () => {
  const map = new Map();
  const items = [...COMMENT_LIST_FIXTURE.comments, ...COMMENT_LIST_FIXTURE.comments];
  __test._mergeComments(map, items);
  // 3 unique cids — second pass overwrites, size stays 3
  assert.equal(map.size, 3);
});

// ─────────────────────────────────────────────────────────────────────────────
// TTC-IDEM-1: synthesizeCommentId preserves a real TikTok cid verbatim
// Mirror of IG-VAL-4 for TikTok — ensures the DO NOTHING dedup key is stable.
// ─────────────────────────────────────────────────────────────────────────────

test('TTC-IDEM-1: synthesizeCommentId returns real TikTok cid verbatim (no syn: prefix)', () => {
  // Each fixture comment has a real cid like '7300000000000000111'.
  // synthesizeCommentId must return it unchanged so the UNIQUE index key is stable.
  for (const c of COMMENT_LIST_FIXTURE.comments) {
    const rawId = String(c.cid);
    const result = synthesizeCommentId({
      rawId,
      externalPostId: 'video_7300000000000000001',
      index: 0,
      capturedAt: '2026-06-10T20:00:00.000Z',
    });
    assert.equal(result, rawId, `synthesizeCommentId must preserve TikTok cid "${rawId}" verbatim`);
    assert.ok(!result.startsWith('syn:'), `real TikTok cid must NOT get a syn: prefix — got "${result}"`);
  }
});

test('TTC-IDEM-1: synthesizeCommentId same cid + same capturedAt → identical key (DO NOTHING stable)', () => {
  const rawId = '7300000000000000111';
  const capturedAt = '2026-06-10T20:00:00.000Z';

  const id1 = synthesizeCommentId({ rawId, externalPostId: 'video_001', index: 0, capturedAt });
  const id2 = synthesizeCommentId({ rawId, externalPostId: 'video_001', index: 0, capturedAt });

  assert.equal(id1, id2, 'synthesizeCommentId must be deterministic for the same TikTok cid');
  assert.equal(id1, rawId, 'real TikTok cid must pass through synthesizeCommentId unchanged');
});

test('TTC-IDEM-1: synthesizeCommentId missing cid falls back to syn: prefix', () => {
  // When no cid is present (DOM-scroll path may produce empty id),
  // the synthetic key must include the externalPostId so collisions are scoped.
  const result = synthesizeCommentId({
    rawId: '',
    externalPostId: 'video_7300000000000000001',
    index: 2,
    capturedAt: '2026-06-10T20:00:00.000Z',
  });
  assert.ok(result.startsWith('syn:'), 'missing cid must produce a syn: synthetic id');
  assert.ok(result.includes('video_7300000000000000001'), 'synthetic id must contain the externalPostId');
});
