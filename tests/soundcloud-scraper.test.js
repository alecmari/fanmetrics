'use strict';

// Parser + flow tests for the CUSTOM PUBLIC SoundCloud scraper (no Apify, no
// network). Fixtures under tests/fixtures/soundcloud/ were captured live from
// soundcloud.com / api-v2.soundcloud.com and are replayed through a mock
// fetchImpl. Covered: hydration→user, asset→client_id, api-v2→tracks→posts,
// the release_metric_points mapping, profile-not-found, abort/cancellation,
// the maxPosts cap + pagination, the null-plays (never-fabricate-0) guard, and
// the display-name-is-not-a-slug error.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const sc = require('../src/scrapers/soundcloud');
const { buildReleasesFromResult } = require('../electron/v2/ingest/soundcloud-discography');

const FX = path.join(__dirname, 'fixtures', 'soundcloud');
const PROFILE_HTML = fs.readFileSync(path.join(FX, 'profile.html'), 'utf8');
const BUNDLE_SNIPPET = fs.readFileSync(path.join(FX, 'asset-bundle-snippet.js'), 'utf8');
const TRACKS_P1 = fs.readFileSync(path.join(FX, 'tracks-page1.json'), 'utf8');
const TRACKS_P2 = fs.readFileSync(path.join(FX, 'tracks-page2.json'), 'utf8');

// --- mock fetch ------------------------------------------------------------

function res(body, { ok = true, status = 200 } = {}) {
  const asText = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok,
    status,
    text: async () => asText,
    json: async () => JSON.parse(asText),
  };
}

// Build a fetchImpl that routes by URL against the captured fixtures. `calls`
// records every requested URL so tests can assert pagination behavior.
function makeFetch(calls, overrides = {}) {
  return async (url) => {
    calls.push(url);
    if (overrides[url]) return overrides[url]();
    if (/^https:\/\/soundcloud\.com\//.test(url)) return res(PROFILE_HTML);
    if (/a-v2\.sndcdn\.com\/assets\//.test(url)) return res(BUNDLE_SNIPPET);
    if (/\/users\/\d+\/tracks/.test(url)) {
      // Page 1 has no "offset=NEXT"; the next_href in the page1 fixture does.
      const page = /offset=NEXT/.test(url) ? TRACKS_P2 : TRACKS_P1;
      return res(page);
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

test.beforeEach(() => sc._resetClientIdCache());

// --- resolveProfileRef -----------------------------------------------------

test('resolveProfileRef accepts a bare slug and a full URL', () => {
  assert.deepEqual(sc.resolveProfileRef('eliasthorne'), {
    slug: 'eliasthorne',
    url: 'https://soundcloud.com/eliasthorne',
  });
  assert.deepEqual(sc.resolveProfileRef('https://soundcloud.com/eliasthorne/tracks'), {
    slug: 'eliasthorne',
    url: 'https://soundcloud.com/eliasthorne',
  });
});

test('resolveProfileRef rejects a display name (spaces) as not-a-slug', () => {
  assert.equal(sc.resolveProfileRef('Elias Thorne III'), null);
  assert.equal(sc.resolveProfileRef(''), null);
  assert.equal(sc.resolveProfileRef('  '), null);
});

// --- hydration -------------------------------------------------------------

test('extractHydration + parseHydrationUser read the exact audience counts', () => {
  const hyd = sc.extractHydration(PROFILE_HTML);
  const user = sc.parseHydrationUser(hyd);
  assert.equal(user.id, 43509695);
  assert.equal(user.username, 'eliasthorne');
  assert.equal(user.followers_count, 8);
  assert.equal(user.followings_count, 5);
  assert.equal(user.track_count, 59);
});

test('parseHydrationUser returns null when there is no user item (404 page)', () => {
  const noUser = [{ hydratable: 'anonymousId', data: 'x' }, { hydratable: 'features', data: {} }];
  assert.equal(sc.parseHydrationUser(noUser), null);
  assert.equal(sc.parseHydrationUser(null), null);
});

test('parseHydrationUser keeps an absent follower count null (never 0)', () => {
  const user = sc.parseHydrationUser([
    { hydratable: 'user', data: { id: 1, username: 'x', followers_count: null, track_count: 3 } },
  ]);
  assert.equal(user.followers_count, null);
  assert.equal(user.track_count, 3);
});

// --- client_id -------------------------------------------------------------

test('extractAssetBundleUrls returns bundles sorted highest-number-first', () => {
  const urls = sc.extractAssetBundleUrls(PROFILE_HTML);
  assert.ok(urls.length >= 2);
  assert.match(urls[0], /\/58-/); // 58 > 54 > 2
});

test('extractClientIdFromBundle pulls the 32-char token out of a bundle', () => {
  assert.equal(sc.extractClientIdFromBundle(BUNDLE_SNIPPET), 'i53MAi5VcJrq7u38ZL1SOZtDi17ds1A0');
  assert.equal(sc.extractClientIdFromBundle('no token here'), null);
});

// --- mapTrackToPost --------------------------------------------------------

test('mapTrackToPost maps playback_count→views/plays and keeps null honest', () => {
  const p1 = JSON.parse(TRACKS_P1);
  const post = sc.mapTrackToPost(p1.collection[0]);
  assert.equal(post.id, '2321029664');
  assert.equal(post.caption, 'Hidden Gems');
  assert.equal(post.views, 249220);
  assert.equal(post.plays, 249220);
  assert.equal(post.likes, 8375);
  assert.equal(post.comments, 91);
  assert.equal(post.shares, 62);

  // A private/withheld playback_count stays null on the RAW post.
  const nullPost = sc.mapTrackToPost(p1.collection[2]);
  assert.equal(nullPost.views, null);
  assert.equal(nullPost.plays, null);
});

// --- full scrape flow ------------------------------------------------------

test('scrape() returns the shared shape with exact followers + per-track plays', async () => {
  const calls = [];
  const out = await sc.scrape({
    platform: { username: 'eliasthorne' },
    maxPosts: 50,
    fetchImpl: makeFetch(calls),
  });

  assert.equal(out.platform, 'SoundCloud');
  assert.equal(out.followers, 8);
  assert.equal(out.followers_source, 'exact');
  assert.equal(out.following, 5);
  assert.equal(out.total_posts, 59);
  assert.equal(out.profile_url, 'https://soundcloud.com/eliasthorne');
  // page1 (3) + page2 (1) tracks paginated via next_href.
  assert.equal(out.recent_posts.length, 4);
  assert.equal(out.recent_posts_sampled, 4);
  const nt = out.recent_posts.find((p) => p.id === '2321029664');
  assert.equal(nt.views, 249220);
  // Averages computed over sampled posts (null metrics counted as 0).
  assert.ok(out.avg_views_recent > 0);
});

test('scrape() honors the maxPosts cap (no second page fetched)', async () => {
  const calls = [];
  const out = await sc.scrape({
    platform: { username: 'eliasthorne' },
    maxPosts: 2,
    fetchImpl: makeFetch(calls),
  });
  assert.equal(out.recent_posts.length, 2);
  // Only the first tracks page should have been requested.
  const trackCalls = calls.filter((u) => /\/tracks/.test(u));
  assert.equal(trackCalls.length, 1);
});

test('scrape() throws a clear error for a display-name handle', async () => {
  await assert.rejects(
    () => sc.scrape({ platform: { username: 'Elias Thorne III' } }),
    /SoundCloud handle not configured.*Elias Thorne III.*set the profile URL\/slug/
  );
});

test('scrape() reports profile-not-found on a 404', async () => {
  const fetchImpl = async (url) => {
    if (/^https:\/\/soundcloud\.com\//.test(url)) return res('not found', { ok: false, status: 404 });
    throw new Error('should not reach here');
  };
  await assert.rejects(
    () => sc.scrape({ platform: { username: 'ghost' }, fetchImpl }),
    /profile not found: ghost/
  );
});

test('scrape() reports profile-not-found when hydration has no user item', async () => {
  const fetchImpl = async (url) => {
    if (/^https:\/\/soundcloud\.com\//.test(url)) {
      return res('<html><script>window.__sc_hydration = [{"hydratable":"features","data":{}}];</script></html>');
    }
    throw new Error('should not reach here');
  };
  await assert.rejects(
    () => sc.scrape({ platform: { username: 'ghost' }, fetchImpl }),
    /profile not found: ghost/
  );
});

test('scrape() propagates AbortError when the signal is already aborted', async () => {
  const ac = new AbortController();
  ac.abort();
  const calls = [];
  await assert.rejects(
    () => sc.scrape({ platform: { username: 'eliasthorne' }, signal: ac.signal, fetchImpl: makeFetch(calls) }),
    (err) => err && err.name === 'AbortError'
  );
});

test('scrape() aborts mid-flight (between profile and tracks)', async () => {
  const ac = new AbortController();
  const fetchImpl = async (url) => {
    if (/^https:\/\/soundcloud\.com\//.test(url)) return res(PROFILE_HTML);
    if (/a-v2\.sndcdn\.com\/assets\//.test(url)) {
      ac.abort(); // cancel after client_id is resolved, before tracks
      return res(BUNDLE_SNIPPET);
    }
    throw new Error('tracks should not be fetched after abort');
  };
  await assert.rejects(
    () => sc.scrape({ platform: { username: 'eliasthorne' }, signal: ac.signal, fetchImpl }),
    (err) => err && err.name === 'AbortError'
  );
});

test('scrape() re-extracts client_id once on an api-v2 401', async () => {
  sc._resetClientIdCache();
  let trackAttempts = 0;
  let bundleFetches = 0;
  const fetchImpl = async (url) => {
    if (/^https:\/\/soundcloud\.com\//.test(url)) return res(PROFILE_HTML);
    if (/a-v2\.sndcdn\.com\/assets\//.test(url)) {
      bundleFetches += 1;
      return res(BUNDLE_SNIPPET);
    }
    if (/\/tracks/.test(url)) {
      trackAttempts += 1;
      if (trackAttempts === 1) return res('unauthorized', { ok: false, status: 401 });
      return res(TRACKS_P2); // page with no next_href
    }
    throw new Error(`unexpected: ${url}`);
  };
  const out = await sc.scrape({ platform: { username: 'eliasthorne' }, fetchImpl });
  assert.equal(trackAttempts, 2); // failed once, retried
  assert.equal(bundleFetches, 2); // client_id re-extracted
  assert.equal(out.recent_posts.length, 1);
});

// --- discography mapping ---------------------------------------------------

function rawResult(posts) {
  return { platform: 'SoundCloud', recent_posts: posts };
}

test('buildReleasesFromResult maps plays onto soundcloud metric points', () => {
  const releases = buildReleasesFromResult(
    rawResult([
      { id: '1', title: 'Rustic Intro', plays: 48424, url: 'https://soundcloud.com/x/rusty-intro' },
      { id: '2', title: 'Hidden Gems', plays: 249220, url: 'https://soundcloud.com/x/nt' },
    ]),
    '2026-06-01'
  );
  assert.equal(releases.length, 2);
  // Display title is the RAW scraped title — the canonical normalizer is the
  // GROUPING key only (see soundcloud-discography.js header).
  const nt = releases.find((r) => r.title === 'Hidden Gems');
  assert.ok(nt);
  assert.equal(nt.releaseType, null);
  assert.equal(nt.points.length, 1);
  assert.equal(nt.points[0].platformKey, 'soundcloud');
  assert.equal(nt.points[0].capturedAt, '2026-06-01');
  assert.equal(nt.points[0].streams, 249220);
  assert.equal(nt.points[0].source, 'scrape');
  assert.equal(nt.points[0].payload.track_id, '2');
});

test('buildReleasesFromResult dedupes same-title tracks keeping max plays', () => {
  const releases = buildReleasesFromResult(
    rawResult([
      { id: 'a', title: 'Hidden Gems', plays: 65248 },
      { id: 'b', title: 'Hidden Gems', plays: 249220 },
    ]),
    '2026-06-01'
  );
  assert.equal(releases.length, 1);
  assert.equal(releases[0].points[0].streams, 249220); // max kept, not summed
});

test('buildReleasesFromResult skips null-plays tracks (never fabricates 0)', () => {
  const releases = buildReleasesFromResult(
    rawResult([
      { id: 'a', title: 'Has Plays', plays: 100 },
      { id: 'b', title: 'Private Track', plays: null },
    ]),
    '2026-06-01'
  );
  assert.equal(releases.length, 1);
  assert.equal(releases[0].title, 'Has Plays');
});

test('buildReleasesFromResult returns [] for an empty track list', () => {
  assert.deepEqual(buildReleasesFromResult(rawResult([]), '2026-06-01'), []);
  assert.deepEqual(buildReleasesFromResult({}, '2026-06-01'), []);
});
