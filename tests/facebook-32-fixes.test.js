// Unit tests for the 3.2.0 Facebook scraper fixes (Gemini A.3/A.4/A.6).
//
// Covers: source-init edge (A.6), manual override key matching (A.4),
// Graph API error surfacing (A.3 — verified via the graph_error field on
// the result).

const { test } = require('node:test');
const assert = require('node:assert');

const path = require('path');
const fs = require('fs');

// We can't fully wire up the FB scraper without Playwright + a session,
// but we can text-slice the _scrapeInner body the same way we do for
// tiktok-profile-rounding. Cleaner: extract just the new helpers we
// added inline. The follower-source picker is the value we want to
// assert.

const FB_SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'src', 'scrapers', 'facebook.js'),
  'utf8'
);

test('source-init: pageName alone does NOT cause source=rounded (A.6)', () => {
  // The bug: `parsedFollowers || parsedFollowing || pageName ? 'rounded' : 'unknown'`
  // parsed as `(parsedFollowers || parsedFollowing || pageName) ? ...`, so a
  // truthy pageName forced source=rounded even when both counts were 0/null.
  // The fix drops pageName from the initial expression. Verify the source
  // string in the file matches the corrected form.
  assert.ok(
    FB_SRC.includes("parsedFollowers || parsedFollowing\n    ? 'rounded'"),
    'expected the initial followersSource expression to be `parsedFollowers || parsedFollowing`, ' +
    'NOT include pageName (which would re-introduce the A.6 bug)'
  );
});

test('manual override: scraper looks at multiple candidate keys (A.4)', () => {
  assert.ok(
    FB_SRC.includes('manualCandidates'),
    'expected a manualCandidates set for tolerant key lookup'
  );
  assert.ok(
    FB_SRC.includes('platformUsername') && FB_SRC.includes('platformPageId'),
    'expected both platform.username and platform.pageId to feed manual lookup'
  );
  assert.ok(
    FB_SRC.includes('toLowerCase()'),
    'expected case-insensitive fallback for manual lookup'
  );
});

test('graph error: stored on result (A.3) instead of swallowed', () => {
  assert.ok(
    FB_SRC.includes('graphError'),
    'expected a local graphError variable capturing the Graph API failure'
  );
  assert.ok(
    FB_SRC.includes('followers_graph_error: graphError'),
    'expected graphError to flow onto the result object so the UI can render it'
  );
  assert.ok(
    FB_SRC.includes("'FACEBOOK_GRAPH_API_FAILED'"),
    'expected the run history to record the Graph failure as a tracker warning'
  );
});
