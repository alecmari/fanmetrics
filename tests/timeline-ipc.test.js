'use strict';

// Timeline IPC boundary tests (S3-T0, DESIGN-SPEC §4.2 / §5 "timeline
// composition — thin").
//
//   1. validateTimelineOpts — requires { startIso, endIso }, accepts an
//      optional now; throws on any malformed shape so a bad renderer call
//      fails fast instead of silently loading an unbounded timeline.
//   2. Channel plumbing — V2.TIMELINE_LOAD is declared in the contract AND
//      preload (the generic mirror test also covers this; the explicit pin
//      here makes a regression message obvious), and ipc-handlers registers
//      it behind validateAccountId + validateTimelineOpts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateTimelineOpts } = require('../electron/shared/validate');

// ---------------------------------------------------------------------------
// validateTimelineOpts
// ---------------------------------------------------------------------------

test('validateTimelineOpts: requires startIso and endIso', () => {
  assert.throws(() => validateTimelineOpts(null), /Invalid timeline opts/);
  assert.throws(() => validateTimelineOpts(undefined), /Invalid timeline opts/);
  assert.throws(() => validateTimelineOpts({}), /Invalid timeline startIso/);
  assert.throws(() => validateTimelineOpts({ startIso: '2026-06-01' }), /Invalid timeline endIso/);
  assert.throws(() => validateTimelineOpts({ endIso: '2026-06-30' }), /Invalid timeline startIso/);
});

test('validateTimelineOpts: accepts a bare ISO date or a full ISO instant for startIso/endIso', () => {
  assert.deepEqual(
    validateTimelineOpts({ startIso: '2026-06-01', endIso: '2026-06-30' }),
    { startIso: '2026-06-01', endIso: '2026-06-30' },
  );
  assert.deepEqual(
    validateTimelineOpts({ startIso: '2026-06-01T00:00:00.000Z', endIso: '2026-06-30T23:59:59.000Z' }),
    { startIso: '2026-06-01T00:00:00.000Z', endIso: '2026-06-30T23:59:59.000Z' },
  );
});

test('validateTimelineOpts: rejects malformed startIso/endIso', () => {
  assert.throws(() => validateTimelineOpts({ startIso: 'not-a-date', endIso: '2026-06-30' }), /Invalid timeline startIso/);
  assert.throws(() => validateTimelineOpts({ startIso: '2026-06-01', endIso: 'not-a-date' }), /Invalid timeline endIso/);
  assert.throws(() => validateTimelineOpts({ startIso: 12345, endIso: '2026-06-30' }), /Invalid timeline startIso/);
  assert.throws(() => validateTimelineOpts({ startIso: '06/01/2026', endIso: '2026-06-30' }), /Invalid timeline startIso/);
});

test('validateTimelineOpts: accepts an optional `now`, rejects malformed', () => {
  assert.deepEqual(
    validateTimelineOpts({ startIso: '2026-06-01', endIso: '2026-06-30', now: '2026-06-01T10:00:00.000Z' }),
    { startIso: '2026-06-01', endIso: '2026-06-30', now: '2026-06-01T10:00:00.000Z' },
  );
  assert.throws(
    () => validateTimelineOpts({ startIso: '2026-06-01', endIso: '2026-06-30', now: 'not-a-date' }),
    /Invalid now/,
  );
});

test('validateTimelineOpts: rejects non-object opts', () => {
  assert.throws(() => validateTimelineOpts([]), /Invalid timeline opts/);
  assert.throws(() => validateTimelineOpts('opts'), /Invalid timeline opts/);
});

// ---------------------------------------------------------------------------
// Channel plumbing pins
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '..');

test('timeline channel is declared in the contract and mirrored in preload', () => {
  const contract = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const preload = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(contract, /TIMELINE_LOAD:\s*'v2:timeline:load'/, 'contract declares the channel');
  assert.match(preload, /TIMELINE_LOAD:\s*'v2:timeline:load'/, 'preload mirrors the channel');
  assert.match(preload, /timeline:\s*\{\s*\n?\s*load:/, 'preload exposes window.api.v2.timeline.load');
});

test('ipc-handlers registers the timeline handler behind the validators', () => {
  const handlers = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const block = handlers.split('CHANNELS.V2.TIMELINE_LOAD')[1];
  assert.ok(block, 'handler registered for CHANNELS.V2.TIMELINE_LOAD');
  const head = block.slice(0, 400);
  assert.match(head, /validateSender\(event\)/, 'sender validated');
  assert.match(head, /validateAccountId\(accountId\)/, 'accountId validated');
  assert.match(head, /validateTimelineOpts\(opts\)/, 'opts validated');
  assert.match(head, /loadTimeline\(accountId, cleanOpts\)/, 'clean opts forwarded to the read model');
});
