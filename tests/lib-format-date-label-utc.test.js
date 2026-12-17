'use strict';

// CC-1 regression: formatDateLabel must render a date-only string in UTC, so a
// UTC-negative local offset (e.g. America/Chicago) does not shift it a day back.
//
// We pin process.env.TZ to America/Chicago BEFORE importing the renderer ESM
// module — the node test runner isolates each test file in its own process, so
// this only affects this file. Pre-CC-1, `new Date('2026-06-01')` (UTC midnight)
// rendered via local toLocaleDateString() showed "May 31" in Chicago.

process.env.TZ = 'America/Chicago';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadLib() {
  return import('file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'lib.js'));
}

test('formatDateLabel renders a date-only string in UTC (no off-by-one in Chicago)', async () => {
  const { formatDateLabel } = await loadLib();
  // The instant 2026-06-01T00:00:00Z is May 31 19:00 in Chicago. UTC render must
  // still say "Jun 1".
  // 2026-09-25 optimize-16 w0b (u06 format kernel): the year prints only when it is not the
  // current year, so the 2026 forms are matched with an optional year.
  assert.match(formatDateLabel('2026-06-01'), /^Jun 1(, 2026)?$/);
});

test('formatDateLabel is stable across month and year boundaries', async () => {
  const { formatDateLabel } = await loadLib();
  // 2026-09-25 optimize-16 w0b (u06 format kernel): year only when not the current year.
  assert.match(formatDateLabel('2026-01-01'), /^Jan 1(, 2026)?$/);
  assert.equal(formatDateLabel('2025-12-31'), 'Dec 31, 2025');
  assert.match(formatDateLabel('2026-03-01'), /^Mar 1(, 2026)?$/);
});

test('formatDateLabel handles a full ISO timestamp by its Central day (UTC only on request)', async () => {
  const { formatDateLabel } = await loadLib();
  // 2026-06-01T02:30:00Z is still May 31 in Chicago, but the UTC date is Jun 1.
  // 2026-09-25 optimize-16 w0b (u06 fix round): an INSTANT is labelled on the
  // Central day (DESIGN-1.6 §4.2 copy-level day basis), the same day its paired
  // age counts from; a caller that appends its own UTC time opts in to UTC.
  // A bare date / UTC-midnight day encoding is still printed as stored (above).
  assert.match(formatDateLabel('2026-06-01T02:30:00Z'), /^May 31(, 2026)?$/);
  assert.match(formatDateLabel('2026-06-01T02:30:00Z', { tz: 'UTC' }), /^Jun 1(, 2026)?$/);
  assert.match(formatDateLabel('2026-06-01T00:00:00Z'), /^Jun 1(, 2026)?$/);
});

test('formatDateLabel returns Never on falsy / unparseable input', async () => {
  const { formatDateLabel } = await loadLib();
  assert.equal(formatDateLabel(''), 'Never');
  assert.equal(formatDateLabel(null), 'Never');
  assert.equal(formatDateLabel('not-a-date'), 'Never');
});
