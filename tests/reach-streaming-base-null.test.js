'use strict';

// HARD-029: reachValue() must treat a streaming-base monthly_listeners (or
// listeners) of <=0 as MISSING, not as a real audience reading.
//
// A failed Apify scrape (monthlyListeners:0 that passed the !=null guard), an
// audience-timeline CSV pre-data row, or a workbook backfill of negatives can
// leave a latest 0/-296 in monthly_listeners. Before the fix, reachValue
// returned Number(monthly_listeners) for any !=null value, so the bogus value
// surfaced as the Spotify reach. After the fix, <=0 falls through to the next
// honest candidate (listeners, then 0).
//
// 2026-09-25 optimize-16 w0-3: "then 0" became "then null" — a row with no
// usable audience metric is a MISSING reading, never a reading of 0 (both
// artists' Apple rows of 2026-09-19 hold no metric and used to publish 0).

const test = require('node:test');
const assert = require('node:assert/strict');

const { reachValue, isStreamingBase } = require('../electron/v2/read-models/reach');

test('reachValue: spotify monthly_listeners=0 falls through, not 0-as-real', () => {
  // No other candidate → null (missing), and never the bogus 0 reading.
  assert.equal(reachValue('spotify', null, 0, null), null);
  // With a positive `listeners` fallback present, the <=0 monthly_listeners is
  // skipped and reach falls through to listeners.
  assert.equal(reachValue('spotify', null, 0, 641), 641);
});

test('reachValue: spotify negative monthly_listeners does not surface', () => {
  assert.equal(reachValue('spotify', null, -296, null), null);
  assert.equal(reachValue('spotify', null, -296, 715), 715);
});

test('reachValue: spotify listeners <=0 also treated as missing', () => {
  assert.equal(reachValue('spotify', null, null, 0), null);
  assert.equal(reachValue('spotify', null, null, -5), null);
});

test('reachValue: genuine positive streaming reading preserved', () => {
  assert.equal(reachValue('spotify', null, 12151, null), 12151);
  assert.equal(reachValue('spotify', null, 0, null), null); // no real reading
  // monthly_listeners wins over listeners when positive.
  assert.equal(reachValue('spotify', null, 12151, 641), 12151);
});

test('reachValue: other streaming bases share the <=0 guard', () => {
  for (const base of ['applemusic', 'apple', 'pandora', 'amazon']) {
    assert.ok(isStreamingBase(base));
    assert.equal(reachValue(base, null, 0, 100), 100, `${base}: 0 ml falls through`);
    assert.equal(reachValue(base, null, -1, null), null, `${base}: neg ml not surfaced`);
  }
  // Compound _\d+ suffix still resolves to the streaming base.
  assert.equal(reachValue('spotify_2', null, 0, 50), 50);
});

test('reachValue: social base unaffected — genuine 0 followers stays 0', () => {
  // Non-streaming base keeps presence-over-truthiness: a real 0 follower count
  // must report 0 (the HARD-029 <=0 guard is streaming-only).
  assert.equal(reachValue('instagram', 0, null, null), 0);
  assert.equal(reachValue('instagram', 5000, null, null), 5000);
});
