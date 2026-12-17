'use strict';

// Instagram GraphQL endpoint drift — the live 2026-07-16 → 2026-08-10 outage.
//
// Instagram moved the profile/timeline payloads from `/graphql/query` to
// `/api/graphql`. instagram-playwright-posts.js matched only the legacy path,
// so `userNode` stayed null on every run and scrapeProfile threw. Measured live
// against the owner's session on 2026-08-10: ~14 hits on /api/graphql vs 2 late
// hits on /graphql/query, and the ONLY response carrying `follower_count` came
// from /api/graphql — served as `content-type: text/javascript`, which is why
// the module's generic "instagram.com + json content-type" catch-all did not
// rescue it either.
//
// These are offline, mutation-detectable checks: narrowing the predicate back to
// either endpoint alone fails them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const SRC = path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram-playwright-posts.js');
const { __test } = require('../src/scrapers/instagram-playwright-posts');
const { isGraphqlResponseUrl } = __test;

test('capture predicate accepts BOTH GraphQL endpoints', () => {
  assert.equal(
    isGraphqlResponseUrl('https://www.instagram.com/api/graphql'),
    true,
    '/api/graphql is what Instagram actually serves the user node from — it MUST match',
  );
  assert.equal(
    isGraphqlResponseUrl('https://www.instagram.com/graphql/query'),
    true,
    'the legacy endpoint still matches — this is a widening, not a swap',
  );
});

test('capture predicate does not match unrelated Instagram URLs', () => {
  for (const url of [
    'https://www.instagram.com/api/v1/feed/user/',
    'https://www.instagram.com/themrsynthman/',
    'https://static.cdninstagram.com/rsrc.php/v4/yW/r/vXfer3jQvhu.js',
    'https://www.instagram.com/api/v1/users/web_profile_info/?username=x',
  ]) {
    assert.equal(isGraphqlResponseUrl(url), false, `${url} must not be treated as a GraphQL response`);
  }
  // Non-strings must never throw — the listener runs on every response.
  assert.equal(isGraphqlResponseUrl(null), false);
  assert.equal(isGraphqlResponseUrl(undefined), false);
  assert.equal(isGraphqlResponseUrl(42), false);
});

test('every GraphQL wait/capture site in the module goes through the shared predicate', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  // The literal path may appear only inside isGraphqlResponseUrl itself (and in
  // comments). Any OTHER executable occurrence means a site drifted back to
  // matching one endpoint by hand.
  const codeLines = src
    .split('\n')
    .filter((line) => !line.trim().startsWith('//') && !line.trim().startsWith('*'));
  const legacyHits = codeLines.filter((l) => l.includes("'/graphql/query'") || l.includes('"/graphql/query"'));
  assert.equal(
    legacyHits.length,
    1,
    `'/graphql/query' must appear in exactly one code site (isGraphqlResponseUrl); found ${legacyHits.length}: ${legacyHits.join(' | ')}`,
  );
  // Both endpoints live in that one helper.
  assert.match(src, /function isGraphqlResponseUrl[\s\S]*?\/api\/graphql/, 'helper must cover /api/graphql');

  // The two waiting sites must call the shared helper, not a literal.
  // One definition + exactly three call sites (profile, Reels tab, enrichPosts).
  const burstDefs = (src.match(/function awaitGraphqlBurst\(/g) || []).length;
  const burstRefs = (src.match(/awaitGraphqlBurst\(page,/g) || []).length;
  assert.equal(burstDefs, 1, 'one shared wait helper');
  assert.equal(burstRefs - burstDefs, 3, 'profile, Reels tab, and enrichPosts all wait via awaitGraphqlBurst');
});

test('the response capture predicate cannot rely on the JSON content-type catch-all', () => {
  const src = fs.readFileSync(SRC, 'utf8');
  // Regression guard for the real trap: /api/graphql arrives as text/javascript,
  // so a path match is mandatory. If someone deletes the explicit path test and
  // leans on the content-type catch-all, this fails.
  const captureFn = src.slice(src.indexOf('function createResponseCapture'));
  const predicate = captureFn.slice(0, captureFn.indexOf('const getResults'));
  assert.match(
    predicate,
    /isGraphqlResponseUrl\(url\)/,
    'createResponseCapture must match the GraphQL endpoints by PATH (they are not served as JSON content-type)',
  );
});
