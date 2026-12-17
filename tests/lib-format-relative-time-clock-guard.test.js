'use strict';

// Health-screen "Needs attention" persistence bug (fix 2): formatRelativeTime
// must not compute a negative diff (future timestamp / minor clock skew) into
// a nonsense string like '-1m ago'. It should read 'just now' deliberately —
// mirrors the diffMs < 0 guard relativeLabel() already has (renderer/social/lib.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadLib() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'lib.js'));
}

test('formatRelativeTime returns "just now" for a timestamp at now', async () => {
  const { formatRelativeTime } = await loadLib();
  // 2026-09-25 optimize-16 w0b (u06 format kernel): one age ladder, always paired with its
  // date ("Sep 25 · just now").
  assert.match(formatRelativeTime(new Date().toISOString()), /^[A-Z][a-z]{2} \d{1,2}(, \d{4})? · just now$/);
});

test('formatRelativeTime returns "just now" (not a negative string) for a future timestamp', async () => {
  const { formatRelativeTime } = await loadLib();
  const future = new Date(Date.now() + 5 * 60 * 1000).toISOString(); // 5 minutes ahead
  const out = formatRelativeTime(future);
  // 2026-09-25 optimize-16 w0b (u06 format kernel): paired with its date.
  assert.match(out, /^[A-Z][a-z]{2} \d{1,2}(, \d{4})? · just now$/);
  assert.doesNotMatch(out, /^-/, 'must never render a negative relative-time string');
});

test('formatRelativeTime still classifies a genuinely past timestamp normally', async () => {
  const { formatRelativeTime } = await loadLib();
  const past = new Date(Date.now() - 90 * 60 * 1000).toISOString(); // 90 minutes ago
  // release-18: the words come from Intl.RelativeTimeFormat (long): "1 hour ago" beside its date.
  assert.match(formatRelativeTime(past), /^[A-Z][a-z]{2} \d{1,2}(, \d{4})? · 1 hour ago$/);
});
