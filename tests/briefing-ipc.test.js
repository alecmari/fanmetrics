'use strict';

// Briefing IPC boundary tests (Phase 2.5, DESIGN-SPEC.md §5 row 2).
//
//   1. validateBriefingOpts — accepts { now?, windowDays? }; throws on
//      malformed values so a bad renderer call fails fast.
//   2. Channel plumbing — V2.BRIEFING_LOAD is declared in the contract AND
//      preload (the generic mirror test also covers this; the explicit pin
//      here makes a regression message obvious), and ipc-handlers registers
//      it behind validateAccountId + validateBriefingOpts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateBriefingOpts } = require('../electron/shared/validate');

// ---------------------------------------------------------------------------
// validateBriefingOpts
// ---------------------------------------------------------------------------

test('validateBriefingOpts: null/absent opts → {}', () => {
  assert.deepEqual(validateBriefingOpts(null), {});
  assert.deepEqual(validateBriefingOpts(undefined), {});
  assert.deepEqual(validateBriefingOpts({}), {});
});

test('validateBriefingOpts: accepts a bare ISO date or a full ISO instant for `now`', () => {
  assert.deepEqual(validateBriefingOpts({ now: '2026-06-01' }), { now: '2026-06-01' });
  assert.deepEqual(validateBriefingOpts({ now: '2026-06-01T10:00:00.000Z' }), { now: '2026-06-01T10:00:00.000Z' });
});

test('validateBriefingOpts: rejects malformed `now`', () => {
  assert.throws(() => validateBriefingOpts({ now: 'not-a-date' }), /Invalid now/);
  assert.throws(() => validateBriefingOpts({ now: 12345 }), /Invalid now/);
  assert.throws(() => validateBriefingOpts({ now: '06/01/2026' }), /Invalid now/);
});

test('validateBriefingOpts: accepts windowDays integers, rejects malformed', () => {
  assert.deepEqual(validateBriefingOpts({ windowDays: 7 }), { windowDays: 7 });
  assert.deepEqual(validateBriefingOpts({ windowDays: 14 }), { windowDays: 14 });
  assert.throws(() => validateBriefingOpts({ windowDays: 0 }), /Invalid briefing windowDays/);
  assert.throws(() => validateBriefingOpts({ windowDays: -1 }), /Invalid briefing windowDays/);
  assert.throws(() => validateBriefingOpts({ windowDays: 1.5 }), /Invalid briefing windowDays/);
  assert.throws(() => validateBriefingOpts({ windowDays: 9999 }), /Invalid briefing windowDays/);
});

test('validateBriefingOpts: rejects non-object opts', () => {
  assert.throws(() => validateBriefingOpts([]), /Invalid briefing opts/);
  assert.throws(() => validateBriefingOpts('opts'), /Invalid briefing opts/);
});

// ---------------------------------------------------------------------------
// Channel plumbing pins
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '..');

// 2026-09-24 optimize-16 C2: v2:briefing:load had zero renderer callers and was removed from contract+preload+handlers; the read model stays (report period section).
test('briefing channel is retired from the IPC surface (contract, preload, handlers)', () => {
  const contract = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const preload = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'preload.js'), 'utf8');
  const handlers = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  assert.doesNotMatch(contract, /BRIEFING_LOAD:\s*'v2:briefing:load'/);
  assert.doesNotMatch(preload, /v2:briefing:load|C\.V2\.BRIEFING_LOAD/);
  assert.doesNotMatch(handlers, /CHANNELS\.V2\.BRIEFING_LOAD/);
});
