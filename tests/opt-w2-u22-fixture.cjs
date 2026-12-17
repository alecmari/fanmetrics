'use strict';

// tests/opt-w2-u22-fixture.cjs — a real-shaped Content universe (the output
// of adapters/content-adapter.js loadContentVM) for render tests of the 1.6
// Content screen (optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
// Built THROUGH the adapter: rows shaped like post-history-read-model output
// go through loadContentVM with a read-model double, so the fixture can never
// drift from the real upload shape. Figures and dates are the clone's own
// (Elias Thorne's Voice clip, Sep 2026), so a rendered string can be checked
// against a real number.

const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (p) => 'file://' + path.join(ROOT, 'renderer', 'social', p);

// Post-history rows (the read model's field names), newest first.
const ROWS = Object.freeze([
  {
    id: 1644, platform: 'tiktok', basePlatform: 'tiktok', postType: 'short', handle: 'eliasthornemusic',
    caption: "singing with raphael dubré on the stage❤️ @BTV's The Stage #thestage #raphaeldubré",
    captionMissing: false, groupId: null, publishedAt: '2026-09-19T19:27:06.000Z',
    url: 'https://www.tiktok.com/@eliasthornemusic/video/7687330062657323451', coverUrl: 'https://cdn.example/tt.jpg',
    likes: 7536, comments: 38, views: 69274, shares: 179, saves: null, capturedAt: '2026-09-21T18:05:44.663Z',
    history: [{ day: '2026-09-21', capturedAt: '2026-09-21T18:05:44.663Z', views: 69274, likes: 7536, comments: 38 }],
  },
  {
    id: 1646, platform: 'youtube', basePlatform: 'youtube', postType: 'short', handle: 'eliasthornemusic',
    caption: 'singing with raphael dubré on The Stage #thestage #raphaeldubre #blindauditions',
    captionMissing: false, groupId: null, publishedAt: '2026-09-16T03:01:11Z',
    url: 'https://youtube.com/watch?v=H2CAjLf8gGM', coverUrl: null,
    likes: 9600, comments: 82, views: 627007, shares: null, saves: null, capturedAt: '2026-09-21T18:05:45.815Z',
    history: [{ day: '2026-09-21', capturedAt: '2026-09-21T18:05:45.815Z', views: 627007, likes: 9600, comments: 82 }],
  },
  {
    id: 1651, platform: 'instagram', basePlatform: 'instagram', postType: 'video', handle: 'eliasthornemusic',
    caption: 'singing with raphael dubré on the stage❤️ @btvthestage @raphaeldubre\n\n#thestage #raphaeldubré',
    captionMissing: false, groupId: null, publishedAt: '2026-09-15T18:06:30.000Z',
    url: 'https://www.instagram.com/reel/DdQ/', coverUrl: 'https://cdn.example/ig.jpg',
    likes: 198743, comments: 662, views: 4221780, shares: null, saves: null, capturedAt: '2026-09-21T21:01:03.921Z',
    history: [{ day: '2026-09-21', capturedAt: '2026-09-21T21:01:03.921Z', views: 4221780, likes: 198743, comments: 662 }],
  },
  {
    // Facebook: a Central-midnight (day-only) date, two captures.
    id: 1631, platform: 'facebook', basePlatform: 'facebook', postType: 'video', handle: 'eliasthornemusic',
    caption: 'singing with raphael dubré on the stage❤️ The Stage Raphael Dubré... See more',
    captionMissing: false, groupId: null, publishedAt: '2026-09-14T05:00:00.000Z',
    url: 'https://www.facebook.com/eliasthornemusic/videos/1', coverUrl: null,
    likes: null, comments: 191, views: 492630, shares: 549, saves: null, capturedAt: '2026-09-21T18:06:07.944Z',
    history: [
      { day: '2026-09-14', capturedAt: '2026-09-14T20:00:00.000Z', views: 172, likes: null, comments: 3 },
      { day: '2026-09-21', capturedAt: '2026-09-21T18:06:07.944Z', views: 492630, likes: null, comments: 191 },
    ],
  },
  {
    // Facebook: a time worked back from a relative label ("5d": a millisecond
    // fraction), a different caption: its own post.
    id: 1648, platform: 'facebook', basePlatform: 'facebook', postType: 'video', handle: 'eliasthornemusic',
    caption: 'My reaction to singing with Raphael Dubré The Stage ... See more',
    captionMissing: false, groupId: null, publishedAt: '2026-09-16T17:05:10.123Z',
    url: 'https://www.facebook.com/eliasthornemusic/videos/2', coverUrl: null,
    likes: null, comments: 106, views: 154657, shares: null, saves: null, capturedAt: '2026-09-21T18:06:07.944Z',
    history: [{ day: '2026-09-21', capturedAt: '2026-09-21T18:06:07.944Z', views: 154657, likes: null, comments: 106 }],
  },
  {
    // An Instagram photo: views are not a metric for photos.
    id: 1650, platform: 'instagram', basePlatform: 'instagram', postType: 'image', handle: 'eliasthornemusic',
    caption: 'we got some shows coming up!!! tickets available on my website!',
    captionMissing: false, groupId: null, publishedAt: '2026-09-17T15:59:15.000Z',
    url: 'https://www.instagram.com/p/Dd1/', coverUrl: null,
    likes: 82, comments: 0, views: null, shares: null, saves: null, capturedAt: '2026-09-21T21:01:03.921Z',
    history: [{ day: '2026-09-21', capturedAt: '2026-09-21T21:01:03.921Z', views: null, likes: 82, comments: 0 }],
  },
]);

async function contentUniverseFixture({ rows = ROWS, anchor = '2026-09-21', total = null } = {}) {
  const { loadContentVM } = await import(url('adapters/content-adapter.js'));
  const prev = global.window;
  global.window = {
    api: {
      v2: {
        postHistory: {
          load: async (_id, opts) => {
            const off = (opts && opts.offset) || 0;
            const lim = Math.min((opts && opts.limit) || 50, 500);
            return {
              accountId: 'artist-1',
              total: total == null ? rows.length : total,
              posts: rows.slice(off, off + lim).map((r) => ({ ...r })),
              aggregates: null,
              window: { anchorDate: anchor, anchorSource: 'post-capture', rangeDays: null, startDate: null, endDate: anchor },
            };
          },
        },
        personas: { list: async () => ({ personas: [{ id: 'p1', name: 'Elias Thorne III', isPrimary: true, platforms: ['tiktok', 'youtube', 'instagram', 'facebook'].map((platformKey) => ({ platformKey })) }] }) },
      },
      accounts: { list: async () => ({ accounts: [{ id: 'artist-1', platforms: { tiktok: { username: '@eliasthornemusic' }, youtube: { username: '@eliasthornemusic' }, instagram: { username: '@eliasthornemusic' }, facebook: { username: 'eliasthornemusic' } } }], revision: 1 }) },
    },
  };
  try {
    return await loadContentVM('artist-1');
  } finally {
    if (prev === undefined) delete global.window; else global.window = prev;
  }
}

// A posts:performance group summary for the auto-grouped Voice clip
// (the ONE rule's output shape, presentation/post-performance groupPerformance).
function voicePerf(key) {
  const byPost = new Map();
  byPost.set(1631, {
    postId: 1631, basePlatform: 'facebook', basis: 'same_age', ratio: 485.1,
    words: { badge: { text: '485×', words: '485× usual', muted: false, approx: false }, compact: '485× · 8 videos, same age', display: '485× usual (usual ≈ 1,016 views at 7 days)', basisText: 'Median of 8 Facebook videos published Jun 16 – Sep 13, each read at 4–10 days old.' },
  });
  byPost.set(1651, {
    postId: 1651, basePlatform: 'instagram', basis: 'ages_differ', ratio: 217.5,
    words: { badge: { text: '≈ 217×', words: '≈ 217× usual', muted: true, approx: true, label: 'ages differ' }, compact: '≈ 217× · 9 reels, ages differ', display: '≈ 217× usual (usual ≈ 19,411 views, ages differ)', basisText: 'Median of the latest figures of 9 Instagram reels published Jun 17 – Sep 14.' },
  });
  byPost.set(1646, { postId: 1646, basePlatform: 'youtube', basis: 'none', ratio: null, reasonText: 'No baseline: no earlier YouTube Shorts on this account with views in the 90 days before it (5 needed).', words: { badge: null } });
  return new Map([[key, {
    lead: byPost.get(1651), badge: byPost.get(1651).words.badge, best: byPost.get(1631), bestText: 'best: Facebook 485×', needsAttention: false, byPost,
  }]]);
}

module.exports = { ROWS, contentUniverseFixture, voicePerf };
