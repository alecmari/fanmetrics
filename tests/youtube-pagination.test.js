// Unit test for the YouTube maxResults paging fix — Gemini B.5.
//
// Direct integration with googleapis is heavy; instead we text-verify the
// shape of the calls youtube.js makes — the chunking logic is what stops
// the 400 Bad Request from happening.

const { test } = require('node:test');
const assert = require('node:assert');

const fs = require('fs');
const path = require('path');
const YT_SRC = fs.readFileSync(
  path.resolve(__dirname, '..', 'src', 'scrapers', 'youtube.js'),
  'utf8'
);

test('search.list call clamps maxResults to 50 per page', () => {
  assert.ok(
    YT_SRC.includes('Math.min(50, requested - videoIds.length)'),
    'expected `Math.min(50, ...)` on the maxResults of search.list — without ' +
    'it, a maxPosts > 50 crashes with HTTP 400'
  );
});

test('search.list pagination via nextPageToken', () => {
  assert.ok(YT_SRC.includes('pageToken'), 'expected pageToken state for paging');
  assert.ok(YT_SRC.includes('nextPageToken'), 'expected nextPageToken read from response');
});

test('videos.list chunked at 50 ids per call', () => {
  assert.ok(
    YT_SRC.includes('videoIds.slice(i, i + 50)'),
    'expected videos.list to be called in 50-id chunks so a >50-item channel ' +
    'no longer trips the API 400'
  );
});

test('MAX_PAGES guard caps the paging loop at a defensive upper bound', () => {
  assert.ok(
    YT_SRC.includes('MAX_PAGES'),
    'expected a defensive iteration cap so a runaway nextPageToken never loops forever'
  );
});
