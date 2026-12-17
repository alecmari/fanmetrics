'use strict';

// Instagram meta-description fallback — provenance contract.
//
// When neither the captured GraphQL responses nor the direct profile endpoint
// yields a user node, scrapeProfile reads the page's own
// `meta[name="description"]` ("347K Followers, 848 Following, 709 Posts - …").
// That number is TRUNCATED. It is stored with followers_source='rounded' so the
// existing precedence chain can never let it displace an exact value, and it
// carries followers_displayed (which by house invariant exists ONLY for
// rounded sources).
//
// Offline. No network, no browser.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram-playwright-posts.js');
const { __test } = require('../src/scrapers/instagram-playwright-posts');
const { parseProfileMetaDescription } = __test;
const {
  choosePreferredEntry,
  followersQuality,
  SOURCE_RANK,
} = require('../electron/store/shared/analytics-entry');

// The exact string Instagram served for @themrsynthman on 2026-08-10.
const LIVE_META =
  '347K Followers, 848 Following, 709 Posts - Elias Thorne (@themrsynthman) on Instagram: '
  + '"new music out now"';

test('parses the live truncated meta description', () => {
  assert.deepEqual(parseProfileMetaDescription(LIVE_META), {
    followers: 347000,
    following: 848,
    posts: 709,
  });
});

test('parses grouped-integer and SI-suffixed forms', () => {
  assert.equal(parseProfileMetaDescription('1,234 Followers, 56 Following, 78 Posts - x').followers, 1234);
  assert.equal(parseProfileMetaDescription('1.2M Followers, 56 Following, 78 Posts - x').followers, 1200000);
  assert.equal(parseProfileMetaDescription('1 Follower, 0 Following, 0 Posts - x').followers, 1);
});

test('a real zero-follower account parses as data, not as failure', () => {
  // This is the distinction the new-account guard exists for: a successful parse
  // of 0/0/0 is a real brand-new account, not an extraction failure.
  assert.deepEqual(parseProfileMetaDescription('0 Followers, 0 Following, 0 Posts - brand new'), {
    followers: 0,
    following: 0,
    posts: 0,
  });
});

test('absent / malformed descriptions degrade to null rather than a wrong number', () => {
  assert.equal(parseProfileMetaDescription(null), null, 'missing tag');
  assert.equal(parseProfileMetaDescription(''), null, 'empty tag');
  assert.equal(parseProfileMetaDescription('Log in to Instagram'), null, 'no follower clause');
  assert.equal(parseProfileMetaDescription('848 Following, 709 Posts - x'), null, 'follower clause absent');
  assert.equal(
    parseProfileMetaDescription('13.6 Followers, 2 Following, 0 Posts'),
    null,
    'a decimal/dot-grouped figure is ambiguous — better no value than 136 or 13',
  );
  // Must not throw on junk.
  assert.equal(parseProfileMetaDescription({ followers: 5 }), null);
  assert.equal(parseProfileMetaDescription(12345), null);
});

test('"Following" is never mistaken for the follower count', () => {
  const parsed = parseProfileMetaDescription('347K Followers, 848 Following, 709 Posts - x');
  assert.equal(parsed.followers, 347000);
  assert.notEqual(parsed.followers, 848);
});

test('the meta value is stamped rounded — and rounded cannot clobber exact', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const metaBlock = src.slice(src.indexOf('Last resort: the page'), src.indexOf('followers === 0 && totalPosts === 0'));
  assert.match(metaBlock, /followersSource = 'rounded'/, "the meta path must stamp 'rounded'");
  assert.doesNotMatch(metaBlock, /followersSource = 'exact'/, 'the meta path must never claim exactness');

  // And the ranking actually protects the exact value.
  assert.ok(SOURCE_RANK.exact > SOURCE_RANK.rounded, 'exact must outrank rounded');
  const exact = { followers: 347333, followers_source: 'exact', scraped_at: '2026-08-09T10:00:00.000Z', recent_posts: [] };
  const roundedLater = {
    followers: 347000,
    followers_source: 'rounded',
    followers_displayed: 347000,
    scraped_at: '2026-08-10T10:00:00.000Z',
    recent_posts: [{ likes: 1 }],
  };
  const winner = choosePreferredEntry(exact, roundedLater);
  assert.equal(winner, exact, 'a NEWER rounded meta value must not replace the stored exact count');
  assert.equal(winner.followers, 347333, 'the exact integer survives');
});

test('an exact scrape still wins over a stored rounded meta value', () => {
  const rounded = {
    followers: 347000,
    followers_source: 'rounded',
    followers_displayed: 347000,
    scraped_at: '2026-08-09T10:00:00.000Z',
    recent_posts: [{ likes: 1 }, { likes: 2 }],
  };
  const exactLater = { followers: 347333, followers_source: 'exact', scraped_at: '2026-08-10T10:00:00.000Z', recent_posts: [] };
  const winner = choosePreferredEntry(rounded, exactLater);
  assert.equal(winner, exactLater, 'the fallback must yield the moment the real number comes back');
});

test('the exact paths label themselves exact, so the tier guard has something to protect', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const exactStamps = (src.match(/followersSource = 'exact'/g) || []).length;
  assert.equal(exactStamps, 2, "both exact paths (passive user node + direct API) stamp 'exact'");
  // Without the stamp followersQuality() silently treats the entry as rounded.
  assert.equal(followersQuality({}), SOURCE_RANK.rounded, 'an unlabelled entry ranks as rounded — hence the stamp');
});

test('followers_displayed is emitted ONLY for the rounded source', () => {
  const envelope = fs.readFileSync(
    path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram.js'),
    'utf8',
  );
  assert.match(
    envelope,
    /profile\.followersSource === 'rounded' && profile\.followersDisplayed != null/,
    'the envelope must gate followers_displayed on the rounded source',
  );
  const posts = fs.readFileSync(SRC, 'utf8');
  // One `let followersDisplayed = null` declaration + exactly one assignment.
  const declarations = (posts.match(/let followersDisplayed = null;/g) || []).length;
  const displayedWrites = (posts.match(/followersDisplayed = /g) || []).length;
  assert.equal(declarations, 1, 'one declaration');
  assert.equal(displayedWrites - declarations, 1, 'exactly one assignment, inside the rounded branch');
  const roundedBlock = posts.slice(posts.indexOf("followersSource = 'rounded'"));
  assert.match(
    roundedBlock.slice(0, 400),
    /followersDisplayed = followers/,
    'followers_displayed is set in the rounded branch and nowhere else',
  );
});

// ── End-to-end through the real scrapeProfile (offline, fake page) ───────────
//
// A fake Playwright page proves the WIRING, not just the parser: which source
// scrapeProfile actually reaches for, in which order, and what provenance it
// stamps. The fake's GraphQL response is served on `/api/graphql` with
// `content-type: text/javascript` — exactly what Instagram sends and exactly
// what the pre-fix predicate ignored — so narrowing the predicate again fails
// the "exact" case here as well as in the endpoint-drift test.

const { scrapeProfile } = require('../src/scrapers/instagram-playwright-posts');

const USER_NODE_RESPONSE = {
  data: {
    user: {
      username: 'themrsynthman',
      follower_count: 347332,
      following_count: 835,
      media_count: 709,
      profile_pic_url: 'https://scontent.cdninstagram.com/avatar.jpg',
    },
  },
};

function fakePage({ metaDescription = null, graphqlPayload = null, directUser = null } = {}) {
  const listeners = new Set();
  return {
    on(ev, fn) { if (ev === 'response') listeners.add(fn); },
    off(ev, fn) { listeners.delete(fn); },
    url: () => 'https://www.instagram.com/themrsynthman/',
    async goto() {
      if (graphqlPayload) {
        const response = {
          url: () => 'https://www.instagram.com/api/graphql',
          // The real trap: NOT application/json.
          headers: () => ({ 'content-type': 'text/javascript; charset=utf-8' }),
          json: async () => graphqlPayload,
        };
        for (const fn of listeners) fn(response);
      }
      return null;
    },
    // Never settles; awaitGraphqlBurst's own window is what ends the wait.
    waitForResponse: () => new Promise(() => {}),
    async evaluate(fn) {
      const body = String(fn);
      if (body.includes('innerText')) return '';           // checkPageNotFound
      if (body.includes('web_profile_info')) return directUser; // direct profile API
      if (body.includes("meta[name=")) return metaDescription;  // meta fallback
      return undefined;                                     // scrollTo
    },
  };
}

// Collapse the capture window so the suite stays fast. Contained to this file:
// node:test runs each test file in its own process.
async function withInstantTimers(work) {
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (cb, _ms, ...args) => realSetTimeout(cb, 0, ...args);
  try { return await work(); } finally { globalThis.setTimeout = realSetTimeout; }
}

test('e2e: the user node on /api/graphql wins and is stamped exact', async () => {
  const profile = await withInstantTimers(() => scrapeProfile(
    fakePage({ graphqlPayload: USER_NODE_RESPONSE, metaDescription: LIVE_META }),
    'themrsynthman',
    1,
  ));
  assert.equal(profile.followers, 347332, 'the EXACT integer, not the meta 347000');
  assert.equal(profile.followersSource, 'exact');
  assert.equal(profile.followersDisplayed, undefined, 'no displayed value on an exact source');
  assert.equal(profile.totalPosts, 709);
});

test('e2e: with no user node anywhere, the meta description carries the run as ROUNDED', async () => {
  const profile = await withInstantTimers(() => scrapeProfile(
    fakePage({ graphqlPayload: null, directUser: null, metaDescription: LIVE_META }),
    'themrsynthman',
    1,
  ));
  assert.equal(profile.followers, 347000, 'the truncated meta figure');
  assert.equal(profile.followersSource, 'rounded', 'labelled honestly — never exact');
  assert.equal(profile.followersDisplayed, 347000, 'the displayed figure is preserved (rounded only)');
  assert.equal(profile.following, 848);
  assert.equal(profile.totalPosts, 709);
});

test('e2e: with nothing at all it fails honestly, without blaming the session', async () => {
  await assert.rejects(
    () => withInstantTimers(() => scrapeProfile(
      fakePage({ graphqlPayload: null, directUser: null, metaDescription: null }),
      'themrsynthman',
      1,
    )),
    (err) => {
      assert.doesNotMatch(err.message, /session/i, 'must not blame the session');
      assert.match(err.message, /E_SCRAPER_NO_DATA/, 'pins the honest error code');
      assert.match(err.message, /api\/graphql/, 'names what was searched');
      return true;
    },
  );
});
