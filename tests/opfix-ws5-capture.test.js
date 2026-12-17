'use strict';

// WS5 capture correctness — CAP-4: shaper exceptions must be counted and
// surfaced in the status DTO (they were silently swallowed, so a parse failure
// looked like "0 captured" with no diagnostic).

const test = require('node:test');
const assert = require('node:assert/strict');

const { CaptureRun } = require('../electron/capture/capture-session');

test('CAP-4: a throwing shaper.shape is counted and surfaced, not swallowed', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  // Force the shaper to throw on the next response.
  const original = run._shaper.shape;
  run._shaper.shape = () => { throw new Error('boom parse'); };
  const matched = run.handleResponse({ url: 'https://example/x', json: {} });
  run._shaper.shape = original;

  assert.equal(matched, false, 'a thrown shaper yields no match (returns false)');
  assert.equal(run.getStatus().counts.shaperErrors, 1, 'the shaper error is counted');
  assert.equal(run.getStatus().counts.responses, 0, 'no fake captured response recorded');
});

test('CAP-4: clean runs report zero shaper errors', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  assert.equal(run.getStatus().counts.shaperErrors, 0);
});
