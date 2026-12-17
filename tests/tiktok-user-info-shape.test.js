'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// TikTok Display API — the REAL response shapes (live finding 2026-09-01).
//
// The first genuine sandbox call after the owner connected eliasthornemusic
// failed `tt_api_malformed`: the client expected `data.user.stats.<field>`,
// while TikTok returns the stats FLAT under `data.user` — exactly as its Get
// User Info reference documents. Every fixture encoded the invented shape, so
// 60+ tests were green against an API that has never replied that way. The
// video-list request had the same class of drift: `fields` was sent in the
// JSON body, where the reference puts it in the query string.
//
// These pins drive the client with the DOCUMENTED shapes (copied from the
// reference examples, not from our fixtures) and assert the request grammar.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const client = require('../electron/tiktok/client');

function store(openId = 'open-a') {
  const data = {
    tiktok: {
      client: { clientId: 'ck', clientSecret: 'cs' },
      [openId]: { refreshToken: 'rt', accessToken: 'at', accessExpiresAt: Date.now() + 3_600_000, refreshExpiresAt: Date.now() + 86_400_000 },
    },
  };
  return { getNamespace: (ns) => JSON.parse(JSON.stringify(data[ns] || {})), setEntry: async () => {}, isAvailable: () => true };
}

// Verbatim from https://developers.tiktok.com/doc/tiktok-api-v2-get-user-info
// with the four user.info.stats fields added at their documented location.
const DOCUMENTED_USER_INFO = {
  data: {
    user: {
      avatar_url: 'https://p19-sign.tiktokcdn-us.com/x.jpeg',
      open_id: '723f24d7-e717-40f8-a2b6-cb8464cd23b4',
      union_id: 'c9c60f44-a68e-4f5d-84dd-ce22faeb0ba1',
      follower_count: 88143,
      following_count: 412,
      likes_count: 1204331,
      video_count: 94,
    },
  },
  error: { code: 'ok', message: '', log_id: '20220829194722CBE87ED59D524E727021' },
};

test('getUserStats parses the DOCUMENTED flat data.user.<field> shape (the live sandbox reply)', async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, json: DOCUMENTED_USER_INFO });
  const out = await client.getUserStats('open-a', { secretStore: store(), fetchImpl });
  assert.deepEqual(out, { follower_count: 88143, following_count: 412, video_count: 94 });
});

test('getUserStats still tolerates the legacy nested data.user.stats shape', async () => {
  const nested = { data: { user: { stats: { follower_count: 1, following_count: 2, video_count: 3 } } }, error: { code: 'ok' } };
  const out = await client.getUserStats('open-a', { secretStore: store(), fetchImpl: async () => ({ ok: true, status: 200, json: nested }) });
  assert.deepEqual(out, { follower_count: 1, following_count: 2, video_count: 3 });
});

test('getUserStats: a user object with NONE of the stat fields is the scope-denied silhouette, not "malformed"', async () => {
  const basicOnly = { data: { user: { open_id: 'x', avatar_url: 'y' } }, error: { code: 'ok' } };
  const out = await client.getUserStats('open-a', { secretStore: store(), fetchImpl: async () => ({ ok: true, status: 200, json: basicOnly }) });
  assert.deepEqual(out, { error: 'tt_scope_required' });
  const noUser = { data: {}, error: { code: 'ok' } };
  const out2 = await client.getUserStats('open-a', { secretStore: store(), fetchImpl: async () => ({ ok: true, status: 200, json: noUser }) });
  assert.deepEqual(out2, { error: 'tt_api_malformed' });
});

test('getVideoList sends `fields` as a QUERY parameter and only max_count/cursor in the body (per the Video List reference)', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    return {
      ok: true, status: 200,
      json: {
        data: {
          videos: [{ id: '12345123451234512345', title: 'Video Title', cover_image_url: 'https://p16-sign.tiktokcdn-us.com/x', like_count: 5, comment_count: 1, share_count: 0, view_count: 90, create_time: 1643332803, video_description: 'd' }],
          cursor: 1643332803000,
          has_more: false,
        },
        error: { code: 'ok', message: '', log_id: 'x' },
      },
    };
  };
  const out = await client.getVideoList('open-a', 20, { secretStore: store(), fetchImpl });
  assert.equal(out.videos.length, 1);
  assert.equal(seen.length, 1);
  const u = new URL(seen[0].url);
  assert.equal(u.origin + u.pathname, 'https://open.tiktokapis.com/v2/video/list/');
  const fields = u.searchParams.get('fields');
  assert.ok(fields && fields.split(',').includes('id') && fields.split(',').includes('view_count'), `fields must ride the query string, got ${fields}`);
  assert.deepEqual(Object.keys(seen[0].body).sort(), ['max_count'], 'the first page body carries max_count only');
  assert.equal(seen[0].body.max_count, 20);
});
