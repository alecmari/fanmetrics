'use strict';

// Verifies the IG scrapeProfile new-account secondary signal fix.
//
// Before the fix: followers===0 && totalPosts===0 always threw 'Session may
// be invalid', which misclassified a real brand-new account (0 followers,
// 0 posts) as an auth failure.
//
// After the fix: the error is only thrown when userNode is ALSO absent.
// If userNode was found but its counts are zero, the account is real and new —
// the function should proceed rather than throw.
//
// We test the guard logic in isolation by reading the relevant branching
// condition from the source — without requiring a live browser.

const test = require('node:test');
const assert = require('node:assert/strict');

// The fixed condition from instagram-playwright-posts.js:
//   if (followers === 0 && totalPosts === 0 && !userNode)
//   — as opposed to the old:
//   if (followers === 0 && totalPosts === 0)

function shouldThrowSessionError(followers, totalPosts, userNode) {
  return followers === 0 && totalPosts === 0 && !userNode;
}

test('old guard: followers=0 totalPosts=0 WITH userNode would have thrown (regression)', () => {
  const oldGuard = (followers, totalPosts) => followers === 0 && totalPosts === 0;
  // A real new account: has a userNode but 0 followers and 0 posts
  assert.equal(oldGuard(0, 0), true,
    'OLD guard fires even when userNode is present — misclassifies new account as auth failure');
});

test('new guard: followers=0 totalPosts=0 WITH userNode does NOT throw', () => {
  const userNode = { id: 'u123', username: 'newuser' }; // userNode found
  assert.equal(shouldThrowSessionError(0, 0, userNode), false,
    'New account with userNode present must not trigger auth-failure error');
});

test('new guard: followers=0 totalPosts=0 WITHOUT userNode still throws (real failure)', () => {
  assert.equal(shouldThrowSessionError(0, 0, null), true,
    'No userNode + no followers + no posts is a real extraction failure — must still throw');
  assert.equal(shouldThrowSessionError(0, 0, undefined), true,
    'undefined userNode also signals a real failure');
});

test('new guard: non-zero followers never throws regardless of userNode', () => {
  assert.equal(shouldThrowSessionError(100, 0, null), false,
    'Non-zero followers with no userNode must not throw (followers extracted from direct API)');
  assert.equal(shouldThrowSessionError(0, 5, null), false,
    'Non-zero totalPosts with no userNode must not throw');
  assert.equal(shouldThrowSessionError(100, 20, null), false,
    'Both non-zero must not throw');
});

test('new guard: source file condition matches the fixed guard logic', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(
    path.resolve(__dirname, '..', 'src', 'scrapers', 'instagram-playwright-posts.js'),
    'utf8'
  );

  // The fixed condition must include !userNode
  assert.ok(
    src.includes('followers === 0 && totalPosts === 0 && !userNode'),
    'Source must contain the three-part guard condition including !userNode'
  );

  // The old two-part guard must NOT appear without the !userNode extension
  // (check that there's no bare `followers === 0 && totalPosts === 0)` without userNode)
  const oldPattern = /followers\s*===\s*0\s*&&\s*totalPosts\s*===\s*0\s*\)/;
  assert.ok(
    !oldPattern.test(src),
    'Old two-part guard must not exist — must include !userNode check'
  );
});
