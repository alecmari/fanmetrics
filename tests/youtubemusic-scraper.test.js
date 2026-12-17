'use strict';

// Parser-level tests for the YouTube Music scraper + its discography bridge.
// These run offline against synthetic InnerTube-shaped fixtures (no network):
// the live shape is verified separately. Covered edge cases: rounded vs exact
// subscriber provenance, "N plays" parsing across magnitudes, channel-id /
// handle extraction, and the discography mapper's dedup + null-plays guard.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  parseArtistBrowse,
  parseCount,
  extractChannelId,
  extractHandle,
} = require('../src/scrapers/youtubemusic');
const {
  buildReleasesFromResult,
} = require('../electron/v2/ingest/youtubemusic-discography');

// --- helpers to build InnerTube-shaped nodes -------------------------------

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

function browseFixture({ name = 'Test Artist', subsText = '173', songs = [] } = {}) {
  return {
    header: {
      musicImmersiveHeaderRenderer: {
        title: { runs: [{ text: name }] },
        thumbnail: {
          musicThumbnailRenderer: {
            thumbnail: { thumbnails: [{ url: 'https://x/sm.jpg', width: 60, height: 60 }, { url: 'https://x/lg.jpg', width: 600, height: 600 }] },
          },
        },
        subscriptionButton: {
          subscribeButtonRenderer: {
            channelId: 'UCtest0000000000000000',
            subscriberCountText: { runs: [{ text: subsText }] },
          },
        },
      },
    },
    contents: {
      singleColumnBrowseResultsRenderer: {
        tabs: [{
          tabRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  { musicShelfRenderer: { title: { runs: [{ text: 'Top songs' }] }, contents: songs } },
                  { musicCarouselShelfRenderer: { contents: [] } },
                ],
              },
            },
          },
        }],
      },
    },
  };
}

// --- parseCount ------------------------------------------------------------

test('parseCount parses magnitudes and tolerates trailing words', () => {
  assert.equal(parseCount('173'), 173);
  assert.equal(parseCount('173 subscribers'), 173);
  assert.equal(parseCount('4.5M'), 4_500_000);
  assert.equal(parseCount('1.9B plays'), 1_900_000_000);
  assert.equal(parseCount('12.3K plays'), 12_300);
  assert.equal(parseCount('1,234'), 1_234);
});

test('parseCount returns null for absent / non-numeric input', () => {
  assert.equal(parseCount(''), null);
  assert.equal(parseCount(null), null);
  assert.equal(parseCount('No plays'), null);
});

// --- channel-id / handle extraction ---------------------------------------

test('extractChannelId pulls UC id from bare id and URLs', () => {
  assert.equal(extractChannelId('UCYN4JXU5IESLde1jwwATU4t'), 'UCYN4JXU5IESLde1jwwATU4t');
  assert.equal(extractChannelId('https://music.youtube.com/channel/UCYN4JXU5IESLde1jwwATU4t'), 'UCYN4JXU5IESLde1jwwATU4t');
  assert.equal(extractChannelId('https://www.youtube.com/channel/UCYN4JXU5IESLde1jwwATU4t/featured'), 'UCYN4JXU5IESLde1jwwATU4t');
  assert.equal(extractChannelId('@SomeArtist'), null);
});

test('extractHandle pulls @handle from raw and URLs', () => {
  assert.equal(extractHandle('@RickAstleyYT'), 'RickAstleyYT');
  assert.equal(extractHandle('https://www.youtube.com/@RickAstleyYT'), 'RickAstleyYT');
  assert.equal(extractHandle('rickastley'), 'rickastley');
});

// --- parseArtistBrowse -----------------------------------------------------

test('parseArtistBrowse extracts name, exact subscribers, avatar, and songs', () => {
  const data = browseFixture({
    name: 'Elias Thorne III',
    subsText: '173',
    songs: [
      songItem({ title: 'Paper Lanterns', videoId: 'vid1', plays: '3.9K plays', album: 'Paper Lanterns' }),
      songItem({ title: 'Marlow', videoId: 'vid2', plays: '3.2K plays', album: 'Marlow' }),
    ],
  });
  const out = parseArtistBrowse(data, 'UCfallback0000000000000');
  assert.equal(out.name, 'Elias Thorne III');
  assert.equal(out.subscribers, 173);
  assert.equal(out.subscribersSource, 'exact'); // plain integer → exact
  assert.equal(out.avatar, 'https://x/lg.jpg'); // largest thumbnail chosen
  assert.equal(out.channelId, 'UCtest0000000000000000'); // from subscribe button
  assert.equal(out.songs.length, 2);
  assert.deepEqual(
    out.songs[0],
    { title: 'Paper Lanterns', videoId: 'vid1', plays: 3900, album: 'Paper Lanterns', thumbnail: '' }
  );
});

test('parseArtistBrowse marks a compact subscriber count as rounded', () => {
  const out = parseArtistBrowse(browseFixture({ subsText: '4.5M' }), 'UCx');
  assert.equal(out.subscribers, 4_500_000);
  assert.equal(out.subscribersSource, 'rounded');
});

test('parseArtistBrowse leaves subscribers null + unknown when absent', () => {
  const data = browseFixture();
  delete data.header.musicImmersiveHeaderRenderer.subscriptionButton;
  const out = parseArtistBrowse(data, 'UCx');
  assert.equal(out.subscribers, null);
  assert.equal(out.subscribersSource, 'unknown');
});

test('parseArtistBrowse tolerates a song row with no play count', () => {
  const data = browseFixture({ songs: [songItem({ title: 'No Plays Yet', videoId: 'v', plays: null })] });
  const out = parseArtistBrowse(data, 'UCx');
  assert.equal(out.songs.length, 1);
  assert.equal(out.songs[0].plays, null);
});

// --- discography mapper ----------------------------------------------------

function rawResult(posts) {
  return { platform: 'YouTube Music', recent_posts: posts };
}

test('buildReleasesFromResult maps plays onto youtubemusic metric points', () => {
  const releases = buildReleasesFromResult(rawResult([
    { id: 'v1', title: 'Paper Lanterns', plays: 3900, album: 'Paper Lanterns' },
    { id: 'v2', title: 'Marlow', plays: 3200, album: 'Marlow' },
  ]), '2026-06-01');

  assert.equal(releases.length, 2);
  const cooler = releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler);
  assert.equal(cooler.releaseType, null);
  assert.equal(cooler.points.length, 1);
  assert.deepEqual(
    { ...cooler.points[0], payload: undefined },
    { platformKey: 'youtubemusic', capturedAt: '2026-06-01', streams: 3900, source: 'scrape', payload: undefined }
  );
  assert.equal(cooler.points[0].payload.video_id, 'v1');
});

test('buildReleasesFromResult dedupes same-title variants keeping max plays', () => {
  const releases = buildReleasesFromResult(rawResult([
    { id: 'audio', title: 'Ambersignal (Official Audio)', plays: 1_900_000 },
    { id: 'bare', title: 'Ambersignal', plays: 2_400_000 },
  ]), '2026-06-01');
  // "(Official Audio)" decoration is stripped → both normalize to one release.
  assert.equal(releases.length, 1);
  assert.equal(releases[0].title, 'Ambersignal');
  assert.equal(releases[0].points[0].streams, 2_400_000); // max kept, not summed
});

test('buildReleasesFromResult skips songs with null plays (never fabricates 0)', () => {
  const releases = buildReleasesFromResult(rawResult([
    { id: 'v1', title: 'Has Plays', plays: 100 },
    { id: 'v2', title: 'No Plays', plays: null },
  ]), '2026-06-01');
  assert.equal(releases.length, 1);
  assert.equal(releases[0].title, 'Has Plays'); // case preserved by normalizeReleaseTitle
});
