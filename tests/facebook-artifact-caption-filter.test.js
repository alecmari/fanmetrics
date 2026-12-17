'use strict';

// FBJ-H1 W2: reject url-less FB "posts" that are actually UI chrome mistaken
// for a caption — comment-count labels, event date-badge chips, and a bare
// page-name label. Fixtures are the REAL examples from the investigation
// (delia-junk-keys.md, account 5e92973e-6893-41d2-92bf-581659f7343e).
//
// Hard rule under test: a post that HAS a real permalink url is NEVER
// dropped, even if its caption text happens to match one of these shapes
// (id-711's class: real post, mis-captioned "Delia Marsh").

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');

const { _isJunkFbCaption, _filterJunkFbPosts } = require('../src/scrapers/facebook');

const FB_SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook.js'),
  'utf8'
);

const PAGE_NAME = 'Delia Marsh';

// ── NP-comment-count (real examples) ────────────────────────────────────────

test('comment-count labels are junk: real examples from the investigation', () => {
  const examples = ['3 Comments', '9 Comments', '5 Comments', '2 Comments', '4 Comments'];
  for (const cap of examples) {
    assert.equal(_isJunkFbCaption(cap, PAGE_NAME), true, `expected "${cap}" to be flagged as junk`);
  }
});

test('comment-count match is case-insensitive and singular-tolerant', () => {
  assert.equal(_isJunkFbCaption('1 comment', PAGE_NAME), true);
  assert.equal(_isJunkFbCaption('1 Comment', PAGE_NAME), true);
  assert.equal(_isJunkFbCaption('12 COMMENTS', PAGE_NAME), true);
});

// ── NP-event-datebadge (real examples) ──────────────────────────────────────

test('event date-badge chips are junk: real examples from the investigation', () => {
  const examples = [
    'Sat, Apr 18',
    'Sun, Oct 11 - Oct 17',
    'Sat, Feb 21',
    'Sun, Mar 1',
    'Wed, Dec 31, 2025',
    'Fri, Dec 12, 2025',
    'Thu, Dec 18, 2025',
    'Sat, Nov 29, 2025',
    'Sat, Feb 28',
    'Sun, May 10 - May 15',
    'Sat, Nov 8, 2025',
    'Sat, Oct 11, 2025',
    'Sat, Apr 25',
    'Sat, Jul 4 at 6 PM',
    'Thu, Jul 16 at 7 PM',
    'Thu, Jun 11',
    'Sat, Jul 4',
  ];
  for (const cap of examples) {
    assert.equal(_isJunkFbCaption(cap, PAGE_NAME), true, `expected "${cap}" to be flagged as junk`);
  }
});

test('event date-badge: lowercase weekday/month and minute-precision time also match', () => {
  assert.equal(_isJunkFbCaption('sat, jul 4 at 6:30 pm', PAGE_NAME), true);
  assert.equal(_isJunkFbCaption('Monday, Jan 5', PAGE_NAME), true);
});

// ── NP-page-name (real examples) ────────────────────────────────────────────

test('bare page-name caption is junk when it exactly matches the account display name', () => {
  assert.equal(_isJunkFbCaption('Delia Marsh', PAGE_NAME), true);
  assert.equal(_isJunkFbCaption('delia marsh', PAGE_NAME), true, 'case-insensitive match');
  assert.equal(_isJunkFbCaption('  Delia Marsh  ', PAGE_NAME), true, 'whitespace-tolerant match');
});

test('page-name match requires pageName to be provided and non-empty', () => {
  assert.equal(_isJunkFbCaption('Delia Marsh', ''), false, 'no pageName to compare against — not flagged as page-name junk');
  assert.equal(_isJunkFbCaption('Delia Marsh', null), false);
});

// ── Negative cases: real captions that CONTAIN these substrings must pass ──

test('a real caption that CONTAINS a comment-count-shaped substring is NOT junk', () => {
  const cap = 'We got 3 Comments on our last post asking about tour dates, here are the details';
  assert.equal(_isJunkFbCaption(cap, PAGE_NAME), false);
});

test('a real caption that CONTAINS a date-badge-shaped substring is NOT junk', () => {
  const cap = 'This Wed, Dec 31, 2025 we are playing a very special New Year show at the venue';
  assert.equal(_isJunkFbCaption(cap, PAGE_NAME), false);
});

test('a real caption that STARTS with the page name but continues is NOT junk', () => {
  const cap = 'Delia Marsh and the band are hitting the road this summer — full tour dates below';
  assert.equal(_isJunkFbCaption(cap, PAGE_NAME), false);
});

test('a real caption that merely contains the page name mid-sentence is NOT junk', () => {
  const cap = "Huge thanks to everyone who came out — Delia Marsh couldn't be more grateful for this incredible community";
  assert.equal(_isJunkFbCaption(cap, PAGE_NAME), false);
});

test('empty caption is not this filter\'s concern (handled elsewhere)', () => {
  assert.equal(_isJunkFbCaption('', PAGE_NAME), false);
  assert.equal(_isJunkFbCaption(null, PAGE_NAME), false);
  assert.equal(_isJunkFbCaption(undefined, PAGE_NAME), false);
});

// ── _filterJunkFbPosts: url-less rejection, url-bearing rows always kept ───

test('_filterJunkFbPosts: rejects url-less junk-shaped posts, keeps everything else', () => {
  const posts = [
    { id: 'fb_1', caption: '3 Comments', url: '' },
    { id: 'fb_2', caption: 'Sat, Jul 4 at 6 PM', url: '' },
    { id: 'fb_3', caption: 'Delia Marsh', url: '' },
    { id: 'pfbid_real1', caption: 'New single out now — stream it everywhere today', url: 'https://facebook.com/x/posts/pfbid_real1' },
  ];
  const kept = _filterJunkFbPosts(posts, PAGE_NAME);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, 'pfbid_real1');
});

test('id-711 class: a post WITH a real permalink is NEVER dropped, even with a junk-shaped caption', () => {
  // Real example: rowid=711, ext=1317475606565289, a real /videos/ permalink,
  // caption mis-captured as the bare page name "Delia Marsh".
  const posts = [
    {
      id: '1317475606565289',
      caption: 'Delia Marsh',
      url: 'https://www.facebook.com/DeliaMarshMusic/videos/1317475606565289',
      likes: 42,
    },
  ];
  const kept = _filterJunkFbPosts(posts, PAGE_NAME);
  assert.equal(kept.length, 1, 'a post with a real permalink must survive the filter regardless of caption');
  assert.equal(kept[0].id, '1317475606565289');
  assert.equal(kept[0].caption, 'Delia Marsh', 'caption is passed through unmodified by the filter itself');
});

test('id-711 class also holds for date-badge and comment-count shaped captions with a real url', () => {
  const posts = [
    { id: 'pfbidA', caption: 'Sat, Jul 4 at 6 PM', url: 'https://facebook.com/x/posts/pfbidA' },
    { id: 'pfbidB', caption: '3 Comments', url: 'https://facebook.com/x/videos/pfbidB' },
  ];
  const kept = _filterJunkFbPosts(posts, PAGE_NAME);
  assert.equal(kept.length, 2, 'both url-bearing posts survive despite junk-shaped captions');
});

test('_filterJunkFbPosts: mixed batch matching the investigation inventory shape', () => {
  const posts = [
    // DELETE class: url-less page-name shells
    { id: 'fb_2d8a5a7eb910', caption: 'Delia Marsh', url: '' },
    { id: 'fb_f448728a6218', caption: 'Delia Marsh', url: '' },
    // NP-event-datebadge, url-less
    { id: 'fb_48085b90b719', caption: 'Sat, Apr 18', url: '' },
    { id: 'fb_0bbb5d7b4c01', caption: 'Sun, Oct 11 - Oct 17', url: '' },
    // NP-comment-count, url-less
    { id: 'fb_6fecf9d5248c', caption: '3 Comments', url: '' },
    // REPAIRABLE class: id-711, real url, junk-shaped caption
    { id: '1317475606565289', caption: 'Delia Marsh', url: 'https://www.facebook.com/DeliaMarshMusic/videos/1317475606565289' },
    // Genuine real posts
    { id: 'pfbid_r1', caption: 'almost time for tonight\'s fb live connection concert', url: 'https://facebook.com/x/posts/pfbid_r1' },
    { id: 'pfbid_r2', caption: 'big love and many thanks to all who tuned in and supported', url: 'https://facebook.com/x/posts/pfbid_r2' },
  ];
  const kept = _filterJunkFbPosts(posts, PAGE_NAME);
  const keptIds = kept.map((p) => p.id).sort();
  assert.deepEqual(keptIds, ['1317475606565289', 'pfbid_r1', 'pfbid_r2'].sort());
});

// ── DOM extraction-order root fix (browser-context code, text-sliced) ──────
//
// The caption-scan loop inside extractPostsFromPage's page.evaluate() runs in
// a real browser and can't be unit-tested against a synthetic DOM without
// duplicating ~250 lines of extraction logic. Following the project's
// established pattern for this exact constraint (see facebook-32-fixes.test.js),
// we assert the source contains the order-fix instead: a page-name-equal
// candidate must be held as a fallback and scanning must continue, rather than
// accepting+breaking on the first ≥10-char non-numeric/non-date candidate.

test('DOM root fix: page-name-equal caption candidates are held as a fallback, not accepted immediately', () => {
  assert.ok(
    FB_SRC.includes('pageNameFallback'),
    'expected a pageNameFallback variable that defers accepting a page-name-equal candidate'
  );
  assert.ok(
    /if\s*\(pgName\s*&&\s*t\.toLowerCase\(\)\s*===\s*String\(pgName\)\.trim\(\)\.toLowerCase\(\)\)/.test(FB_SRC),
    'expected a case-insensitive, trimmed comparison against the page name'
  );
});

test('DOM root fix: pageName is threaded from extractPageStats through to extractPostsFromPage', () => {
  assert.ok(
    FB_SRC.includes('collectPosts(page, maxPosts, signal, pageId, scrapeReferenceDate, pageName)'),
    'expected pageName to be passed from _scrapeInner into collectPosts'
  );
  assert.ok(
    FB_SRC.includes("[DATE_PAT_SRC, pageId, pageName || '']"),
    'expected pageName to reach the page.evaluate() args array'
  );
});
