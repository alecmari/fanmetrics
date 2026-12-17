'use strict';

// r183: comments stopped after page 1 (~13-20 per post) when TikTok serialised
// has_more / status_code / cursor as strings. Fixtures are synthetic; no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const { __test } = require('../src/scrapers/tiktok-comments');

const { _fetchCommentsForVideo, _cacheHit, MAX_COMMENTS_PER_POST } = __test;

const SIGNED =
  'https://www.tiktok.com/api/comment/list/?aweme_id=1&cursor=0&count=20&msToken=abc&X-Bogus=sig';

function mkComments(start, n) {
  return Array.from({ length: n }, (_, i) => ({
    cid: `c${start + i}`,
    text: `comment ${start + i}`,
    user: { unique_id: `u${start + i}` },
    digg_count: 1,
    create_time: 1700000000,
  }));
}

// Page data: array of {comments, has_more, cursor, status_code} served in order.
function makePage(pages) {
  let fetchIdx = 0;
  const urls = [];
  const firstResp = {
    url: () => SIGNED,
    json: async () => pages[0],
  };
  const page = {
    waitForResponse: async () => firstResp,
    goto: async () => {},
    mouse: { wheel: async () => {} },
    getByRole: () => ({
      first: () => ({ waitFor: async () => {}, click: async () => {} }),
    }),
    locator: () => ({
      first: () => ({ waitFor: async () => {}, click: async () => {} }),
    }),
    waitForTimeout: async () => {},
    evaluate: async (_fn, arg) => {
      fetchIdx += 1;
      urls.push(arg && arg.url);
      return pages[fetchIdx] || { status_code: 0, comments: [], has_more: 0, cursor: 0 };
    },
  };
  return { page, urls };
}

async function run(pages) {
  const { page, urls } = makePage(pages);
  const res = await _fetchCommentsForVideo(page, 'v1', 'https://www.tiktok.com/@a/video/1', null, {});
  return { res, urls };
}

for (const [label, hm] of [
  ['number 1', 1],
  ['boolean true', true],
  ["string '1'", '1'],
  ["string 'true'", 'true'],
]) {
  test(`has_more as ${label} continues past page 1`, async () => {
    const { res, urls } = await run([
      { status_code: 0, comments: mkComments(0, 15), has_more: hm, cursor: 15 },
      { status_code: 0, comments: mkComments(15, 15), has_more: 0, cursor: 30 },
    ]);
    assert.equal(res.error, null);
    assert.equal(res.comments.length, 30);
    assert.equal(urls.length, 1);
  });
}

test('string cursor and string status_code paginate; signed params survive', async () => {
  const { res, urls } = await run([
    { status_code: '0', comments: mkComments(0, 13), has_more: '1', cursor: '13' },
    { status_code: '0', comments: mkComments(13, 20), has_more: '1', cursor: '33' },
    { status_code: '0', comments: mkComments(33, 7), has_more: '0', cursor: '40' },
  ]);
  assert.equal(res.error, null);
  assert.equal(res.comments.length, 40);
  assert.equal(urls.length, 2);
  assert.ok(urls[0].includes('cursor=13'));
  assert.ok(urls[1].includes('cursor=33'));
  assert.ok(urls[0].includes('msToken=abc') && urls[0].includes('X-Bogus=sig'));
});

test("cursor '0' with has_more true stops instead of looping", async () => {
  const { res, urls } = await run([
    { status_code: 0, comments: mkComments(0, 10), has_more: 1, cursor: '0' },
  ]);
  assert.equal(res.comments.length, 10);
  assert.equal(urls.length, 0);
});

test('cap stays at 200 even if TikTok keeps saying has_more', async () => {
  assert.equal(MAX_COMMENTS_PER_POST, 200);
  const pages = [];
  for (let p = 0; p < 30; p++) {
    pages.push({ status_code: 0, comments: mkComments(p * 20, 20), has_more: '1', cursor: String((p + 1) * 20) });
  }
  const { res } = await run(pages);
  assert.equal(res.comments.length, 200);
});

test('truncated cache (fewer than min(declared, 200)) is refetched, full cache is served', () => {
  const mk = (n, declared) => ({
    scrapedAt: new Date().toISOString(),
    posts: new Map([['p1', { commentCount: declared, comments: mkComments(0, n) }]]),
  });
  assert.equal(_cacheHit(mk(15, 80), 'p1', 80), null);
  assert.equal(_cacheHit(mk(150, 500), 'p1', 500), null);
  assert.ok(_cacheHit(mk(80, 80), 'p1', 80));
  assert.ok(_cacheHit(mk(200, 500), 'p1', 500));
});
