'use strict';

// Full-catalog tests for the YouTube Music scraper: the Top-songs shelf's
// bottomEndpoint → full songs playlist walk (with continuations), the caps that
// bound it, the shelf-only fallback on playlist failure, and the discography
// ingest's preference for the uncapped result.songs list. Offline — synthetic
// InnerTube-shaped fixtures via fetchImpl, no network.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  scrape,
  parseArtistBrowse,
  parsePlaylistSongs,
  mergeSongLists,
} = require('../src/scrapers/youtubemusic');
const {
  buildReleasesFromResult,
} = require('../electron/v2/ingest/youtubemusic-discography');

const CHANNEL = 'UCtest000000000000000000';

// --- fixture builders (mirror youtubemusic-scraper.test.js helpers) ---------

function flexCol(text, nav) {
  const run = { text };
  if (nav) run.navigationEndpoint = nav;
  return { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [run] } } };
}

function songItem({ title, videoId, plays, album }) {
  const cols = [
    flexCol(title, videoId ? { watchEndpoint: { videoId } } : null),
    flexCol('Some Artist', { browseEndpoint: { browseId: 'UCartist00000000000000' } }),
  ];
  if (plays != null) cols.push(flexCol(plays));
  if (album) cols.push(flexCol(album, { browseEndpoint: { browseId: 'MPREb_album0001' } }));
  return {
    musicResponsiveListItemRenderer: {
      flexColumns: cols,
      ...(videoId ? { playlistItemData: { videoId } } : {}),
    },
  };
}

function artistFixture({ songs = [], songsBrowseId = null } = {}) {
  const shelf = {
    title: { runs: [{ text: 'Top songs' }] },
    contents: songs,
  };
  if (songsBrowseId) {
    shelf.bottomEndpoint = { browseEndpoint: { browseId: songsBrowseId, params: 'ggMCCAI%3D' } };
  }
  return {
    header: {
      musicImmersiveHeaderRenderer: {
        title: { runs: [{ text: 'Test Artist' }] },
        subscriptionButton: {
          subscribeButtonRenderer: {
            channelId: CHANNEL,
            subscriberCountText: { runs: [{ text: '173' }] },
          },
        },
      },
    },
    contents: {
      singleColumnBrowseResultsRenderer: {
        tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicShelfRenderer: shelf }] } } } }],
      },
    },
  };
}

// First-page playlist browse response (musicPlaylistShelfRenderer).
function playlistFixture({ songs = [], continuation = null } = {}) {
  const shelf = { contents: songs };
  if (continuation) {
    shelf.continuations = [{ nextContinuationData: { continuation } }];
  }
  return {
    contents: {
      singleColumnBrowseResultsRenderer: {
        tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: [{ musicPlaylistShelfRenderer: shelf }] } } } }],
      },
    },
  };
}

// Continuation-page response (continuationContents shape).
function continuationFixture({ songs = [], continuation = null } = {}) {
  const shelf = { contents: songs };
  if (continuation) {
    shelf.continuations = [{ nextContinuationData: { continuation } }];
  }
  return { continuationContents: { musicPlaylistShelfContinuation: shelf } };
}

const BOOTSTRAP_HTML =
  '<html>"INNERTUBE_API_KEY":"test-key","INNERTUBE_CLIENT_VERSION":"1.0","VISITOR_DATA":"vd"</html>';

// fetchImpl router: channel page → HTML bootstrap; /browse → handler(body, url).
function makeFetch(onBrowse) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/youtubei/v1/browse')) {
      const body = init.body ? JSON.parse(init.body) : {};
      const json = onBrowse(body, u);
      return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
    }
    return { ok: true, status: 200, text: async () => BOOTSTRAP_HTML, json: async () => ({}) };
  };
}

function nSongs(prefix, n, offset = 0) {
  return Array.from({ length: n }, (_, i) =>
    songItem({ title: `${prefix} ${offset + i + 1}`, videoId: `vid${prefix}${offset + i + 1}`, plays: '1K plays' }));
}

// --- parser units ------------------------------------------------------------

test('parseArtistBrowse captures the songs shelf bottomEndpoint', () => {
  const parsed = parseArtistBrowse(artistFixture({
    songs: nSongs('Top', 5), songsBrowseId: 'VLOLAKtest',
  }), CHANNEL);
  assert.equal(parsed.songs.length, 5);
  assert.deepEqual(parsed.songsBrowse, { browseId: 'VLOLAKtest', params: 'ggMCCAI%3D' });
});

test('parseArtistBrowse: no bottomEndpoint → songsBrowse null (graceful)', () => {
  const parsed = parseArtistBrowse(artistFixture({ songs: nSongs('Top', 3) }), CHANNEL);
  assert.equal(parsed.songsBrowse, null);
});

test('parsePlaylistSongs reads the first-page playlist shelf + continuation token', () => {
  const { songs, continuation } = parsePlaylistSongs(playlistFixture({
    songs: nSongs('Song', 4), continuation: 'tok-1',
  }));
  assert.equal(songs.length, 4);
  assert.equal(songs[0].plays, 1000);
  assert.equal(continuation, 'tok-1');
});

test('parsePlaylistSongs reads the continuationContents shape', () => {
  const { songs, continuation } = parsePlaylistSongs(continuationFixture({
    songs: nSongs('More', 2),
  }));
  assert.equal(songs.length, 2);
  assert.equal(continuation, null);
});

test('mergeSongLists dedupes by videoId and never lets null plays clobber a count', () => {
  const shelf = [{ title: 'Hit', videoId: 'v1', plays: 65000, album: 'Inspiration', thumbnail: 't.jpg' }];
  const playlist = [
    { title: 'Hit', videoId: 'v1', plays: null, album: '', thumbnail: '' },
    { title: 'Deep Cut', videoId: 'v2', plays: 120, album: 'B-Sides', thumbnail: '' },
  ];
  const merged = mergeSongLists(shelf, playlist);
  assert.equal(merged.length, 2);
  const hit = merged.find((s) => s.videoId === 'v1');
  assert.equal(hit.plays, 65000, 'shelf plays survive a null playlist value');
  assert.equal(hit.album, 'Inspiration');
});

// --- scrape() end-to-end (offline) -------------------------------------------

test('scrape walks the full songs playlist: songs uncapped, recent_posts capped', async () => {
  const fetchImpl = makeFetch((body, url) => {
    if (url.includes('ctoken=')) return continuationFixture({ songs: nSongs('Page2', 30) });
    if (body.browseId === CHANNEL) return artistFixture({ songs: nSongs('Top', 5), songsBrowseId: 'VLOLAKtest' });
    if (body.browseId === 'VLOLAKtest') return playlistFixture({ songs: nSongs('Page1', 60), continuation: 'tok-1' });
    throw new Error(`unexpected browse: ${JSON.stringify(body)}`);
  });

  const result = await scrape({ platform: { channelId: CHANNEL }, fetchImpl });
  // 5 shelf titles dedupe against the 90 playlist titles only when ids collide —
  // here they're distinct, so 5 + 60 + 30 = 95 total.
  assert.equal(result.songs.length, 95, 'result.songs carries the FULL catalog');
  assert.equal(result.total_posts, 95);
  assert.equal(result.recent_posts.length, 50, 'recent_posts stays capped at default maxPosts');
  assert.ok(result.songs.every((s) => s.plays === 1000));
});

test('scrape small catalog: one tiny page, no continuation, no cap effects', async () => {
  const fetchImpl = makeFetch((body) => {
    if (body.browseId === CHANNEL) return artistFixture({ songs: nSongs('Top', 5), songsBrowseId: 'VLOLAKtest' });
    if (body.browseId === 'VLOLAKtest') return playlistFixture({ songs: nSongs('Top', 10) });
    throw new Error('unexpected');
  });
  const result = await scrape({ platform: { channelId: CHANNEL }, fetchImpl });
  // 5 shelf 'Top 1..5' (vidTop1..5) collide with playlist 'Top 1..10' → 10 unique.
  assert.equal(result.songs.length, 10);
  assert.equal(result.recent_posts.length, 10);
});

test('scrape stops at the songs cap on a runaway continuation chain', async () => {
  let pages = 0;
  const fetchImpl = makeFetch((body, url) => {
    if (url.includes('ctoken=')) {
      pages += 1;
      return continuationFixture({ songs: nSongs(`P${pages}`, 300), continuation: 'tok-next' });
    }
    if (body.browseId === CHANNEL) return artistFixture({ songs: [], songsBrowseId: 'VLOLAKtest' });
    if (body.browseId === 'VLOLAKtest') return playlistFixture({ songs: nSongs('P0', 300), continuation: 'tok-next' });
    throw new Error('unexpected');
  });
  const result = await scrape({ platform: { channelId: CHANNEL }, fetchImpl });
  assert.equal(result.songs.length, 1000, 'hard-capped at MAX_CATALOG_SONGS');
  assert.ok(pages <= 10, `continuation pages bounded (got ${pages})`);
});

test('scrape falls back to the Top-songs shelf when the playlist browse fails', async () => {
  const fetchImpl = makeFetch((body) => {
    if (body.browseId === CHANNEL) return artistFixture({ songs: nSongs('Top', 5), songsBrowseId: 'VLOLAKbroken' });
    throw new Error('playlist exploded');
  });
  const result = await scrape({ platform: { channelId: CHANNEL }, fetchImpl });
  assert.equal(result.songs.length, 5, 'shelf-only fallback');
  assert.equal(result.recent_posts.length, 5);
});

test('scrape propagates an abort raised mid-catalog-walk', async () => {
  const controller = new AbortController();
  const fetchImpl = makeFetch((body, url) => {
    if (url.includes('ctoken=')) throw new Error('should not reach a second page');
    if (body.browseId === CHANNEL) return artistFixture({ songs: [], songsBrowseId: 'VLOLAKtest' });
    if (body.browseId === 'VLOLAKtest') {
      controller.abort(); // cancel lands between page 1 and the continuation
      return playlistFixture({ songs: nSongs('P0', 10), continuation: 'tok-1' });
    }
    throw new Error('unexpected');
  });
  await assert.rejects(
    scrape({ platform: { channelId: CHANNEL }, fetchImpl, signal: controller.signal }),
    (err) => err.name === 'AbortError'
  );
});

// --- discography ingest preference -------------------------------------------

test('buildReleasesFromResult prefers the uncapped songs list over recent_posts', () => {
  const raw = {
    recent_posts: [{ title: 'Only One', plays: 10, id: 'v1', album: '' }],
    songs: [
      { title: 'Song A', videoId: 'va', plays: 100, album: 'LP' },
      { title: 'Song B', videoId: 'vb', plays: 200, album: 'LP' },
    ],
  };
  const releases = buildReleasesFromResult(raw, '2026-06-12');
  assert.equal(releases.length, 2, 'songs list wins');
  const a = releases.find((r) => r.title === 'Song A');
  assert.equal(a.points[0].streams, 100);
  assert.equal(a.points[0].payload.video_id, 'va');
  assert.equal(a.points[0].payload.album, 'LP');
});

test('buildReleasesFromResult falls back to recent_posts for pre-catalog results', () => {
  const raw = { recent_posts: [{ title: 'Legacy', plays: 5, id: 'v0', album: '' }] };
  const releases = buildReleasesFromResult(raw, '2026-06-12');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].points[0].streams, 5);
});
