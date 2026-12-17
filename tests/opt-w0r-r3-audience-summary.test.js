'use strict';

// optimize-16 w0r repair, round 2 (2026-09-25), unit r3-audience-change.
// What replaces the retired cross-platform reach sum wherever "N reach" used to
// print: the absent total ('—') WITH its reason, and the per-account readings,
// each with its named measure and the date of its reading. Values are the real
// clone readings from loadWorkspace() (Elias Thorne, Delia Marsh).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const MAX_AUDIENCE = [
  { platformKey: 'amazon', basePlatform: 'amazon', measure: 'monthly_listeners', value: 24, date: '2026-09-20' },
  { platformKey: 'applemusic', basePlatform: 'applemusic', measure: 'monthly_listeners', value: 41, date: '2026-05-25' },
  { platformKey: 'facebook', basePlatform: 'facebook', measure: 'followers', value: 15845, date: '2026-09-21' },
  { platformKey: 'facebook_2', basePlatform: 'facebook', measure: 'followers', value: 1479, date: '2026-09-21' },
  { platformKey: 'instagram', basePlatform: 'instagram', measure: 'followers', value: 36802, date: '2026-09-21' },
  { platformKey: 'instagram_2', basePlatform: 'instagram', measure: 'followers', value: 346019, date: '2026-09-21' },
  { platformKey: 'pandora', basePlatform: 'pandora', measure: 'monthly_listeners', value: 2, date: '2026-09-20' },
  { platformKey: 'soundcloud', basePlatform: 'soundcloud', measure: 'followers', value: 14, date: '2026-09-21' },
  { platformKey: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', value: 2558, date: '2026-09-20' },
  { platformKey: 'tiktok', basePlatform: 'tiktok', measure: 'followers', value: 87479, date: '2026-09-21' },
  { platformKey: 'tiktok_2', basePlatform: 'tiktok', measure: 'followers', value: 877854, date: '2026-09-21' },
  { platformKey: 'twitch', basePlatform: 'twitch', measure: 'followers', value: 2960, date: '2026-09-21' },
  { platformKey: 'youtube', basePlatform: 'youtube', measure: 'subscribers', value: 6720, date: '2026-09-21' },
  { platformKey: 'youtube_2', basePlatform: 'youtube', measure: 'subscribers', value: 14400, date: '2026-09-21' },
  { platformKey: 'youtubemusic', basePlatform: 'youtubemusic', measure: 'subscribers', value: 180, date: '2026-09-21' },
];
const DELIA_AUDIENCE = [
  { platformKey: 'facebook', basePlatform: 'facebook', measure: 'followers', value: 6612, date: '2026-09-24' },
  { platformKey: 'instagram', basePlatform: 'instagram', measure: 'followers', value: 5349, date: '2026-09-24' },
  { platformKey: 'spotify', basePlatform: 'spotify', measure: 'monthly_listeners', value: 12814, date: '2026-09-20' },
  { platformKey: 'youtubemusic', basePlatform: 'youtubemusic', measure: 'subscribers', value: 843, date: '2026-09-24' },
];

test('summarizeAudience: Elias — no total, a reason naming the measures, largest accounts with their measure', async () => {
  const { summarizeAudience } = await import(url('renderer/social/adapters/workspace-adapter.js'));
  const s = summarizeAudience(MAX_AUDIENCE);
  assert.equal(s.count, 15);
  assert.equal(s.totalLabel, '—', 'the total is absent — never a sum, never 0');
  assert.equal(s.reason, 'not added up: 15 accounts count followers, subscribers and monthly listeners');
  assert.deepEqual(s.shown.map((a) => [a.label, a.valueText, a.noun]), [
    ['TikTok (2nd account)', '877,854', 'followers'],
    ['Instagram (2nd account)', '346,019', 'followers'],
    ['TikTok', '87,479', 'followers'],
  ]);
  assert.equal(s.more, 12);
  assert.equal(s.asOf, '2026-09-21');
  assert.match(s.text, /^877,854 TikTok \(2nd account\) followers · 346,019 Instagram \(2nd account\) followers · 87,479 TikTok followers · 12 more accounts · as of Sep 21/);
  assert.doesNotMatch(JSON.stringify(s), /1,392,377|1392377|1,274,802/, 'never the old cross-platform sum');
});

test('summarizeAudience: Delia — an older reading carries its own date', async () => {
  const { summarizeAudience } = await import(url('renderer/social/adapters/workspace-adapter.js'));
  const s = summarizeAudience(DELIA_AUDIENCE);
  assert.equal(s.asOf, '2026-09-24');
  const spotify = s.shown[0];
  assert.equal(spotify.label, 'Spotify');
  assert.equal(spotify.noun, 'monthly listeners', 'a listener gauge is never called followers');
  assert.equal(spotify.valueText, '12,814');
  assert.equal(spotify.ownDate, true);
  assert.match(s.text, /^12,814 Spotify monthly listeners \(Sep 20[^)]*\) · 6,612 Facebook followers · 5,349 Instagram followers · 1 more account · as of Sep 24/);
});

test('summarizeAudience: absent is absent — empty, junk rows and a genuine 0', async () => {
  const { summarizeAudience } = await import(url('renderer/social/adapters/workspace-adapter.js'));
  const none = summarizeAudience([]);
  assert.equal(none.count, 0);
  assert.equal(none.reason, 'no audience reading captured yet');
  assert.equal(none.text, '');
  assert.equal(summarizeAudience(undefined).count, 0);
  const junk = summarizeAudience([
    { platformKey: 'instagram', measure: 'followers', value: null, date: '2026-09-21' },
    { platformKey: 'instagram', measure: 'followers', value: '', date: '2026-09-21' },
    { platformKey: 'tiktok', measure: 'likes', value: 5, date: '2026-09-21' },
    { platformKey: 'soundcloud', measure: 'followers', value: 0, date: '2026-09-21' },
  ]);
  assert.equal(junk.count, 1, 'null / empty / unnamed measures are dropped; a real 0 stays a reading');
  assert.equal(junk.shown[0].valueText, '0');
});

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — the Roster no longer prints a level or a "combined reach" line; each account is its own row (tests/opt-w2-u210-roster-view.test.js).
//   was: test('roster adapter: live artist level = "—" combined reach + reason + per-account readings; one account states itself')

// 2026-09-25 optimize-16 w2b1 (u210): RETIRED with the markup it pinned — fixture artists are deleted with the Roster rebuild (tests/opt-w2-u210-roster-view.test.js pins real-data only).
//   was: test('roster adapter: a labelled fixture artist still states its own fixture level (no level object)')
