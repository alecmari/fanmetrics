'use strict';

// Trends-hub IPC boundary tests (3.6 cross-domain hub).
//
//   1. validateTrendsHubOpts — accepts { personaId?, rangeDays, group } in the
//      same style as validateTrendsOpts; throws on malformed values so a bad
//      renderer call fails fast instead of silently mis-bucketing.
//   2. Channel plumbing — V2.TRENDS_HUB_LOAD is declared in the contract AND
//      preload (the generic mirror test also covers this; the explicit pin
//      here makes a regression message obvious), and ipc-handlers registers it
//      behind validateAccountId + validateTrendsHubOpts.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { validateTrendsHubOpts } = require('../electron/shared/validate');

// ---------------------------------------------------------------------------
// validateTrendsHubOpts
// ---------------------------------------------------------------------------

test('validateTrendsHubOpts: null/absent opts → {}', () => {
  assert.deepEqual(validateTrendsHubOpts(null), {});
  assert.deepEqual(validateTrendsHubOpts(undefined), {});
  assert.deepEqual(validateTrendsHubOpts({}), {});
});

test('validateTrendsHubOpts: accepts rangeDays integers, normalizes all/null to 0', () => {
  assert.deepEqual(validateTrendsHubOpts({ rangeDays: 90 }), { rangeDays: 90 });
  assert.deepEqual(validateTrendsHubOpts({ rangeDays: 0 }), { rangeDays: 0 });
  assert.deepEqual(validateTrendsHubOpts({ rangeDays: 'all' }), { rangeDays: 0 });
  assert.deepEqual(validateTrendsHubOpts({ rangeDays: null }), { rangeDays: 0 });
});

test('validateTrendsHubOpts: rejects malformed rangeDays', () => {
  assert.throws(() => validateTrendsHubOpts({ rangeDays: -1 }), /Invalid trendsHub rangeDays/);
  assert.throws(() => validateTrendsHubOpts({ rangeDays: 1.5 }), /Invalid trendsHub rangeDays/);
  assert.throws(() => validateTrendsHubOpts({ rangeDays: '90' }), /Invalid trendsHub rangeDays/);
  assert.throws(() => validateTrendsHubOpts({ rangeDays: 99999 }), /Invalid trendsHub rangeDays/);
});

test('validateTrendsHubOpts: accepts the three bucket groups, rejects others', () => {
  assert.deepEqual(validateTrendsHubOpts({ group: 'daily' }), { group: 'daily' });
  assert.deepEqual(validateTrendsHubOpts({ group: 'weekly' }), { group: 'weekly' });
  assert.deepEqual(validateTrendsHubOpts({ group: 'monthly' }), { group: 'monthly' });
  assert.deepEqual(validateTrendsHubOpts({ group: null }), {}, 'null group = read-model default');
  assert.throws(() => validateTrendsHubOpts({ group: 'hourly' }), /Invalid trendsHub group/);
  assert.throws(() => validateTrendsHubOpts({ group: 'WEEKLY' }), /Invalid trendsHub group/);
  assert.throws(() => validateTrendsHubOpts({ group: 7 }), /Invalid trendsHub group/);
});

test('validateTrendsHubOpts: personaId passes through; absent/null omitted', () => {
  const out = validateTrendsHubOpts({ personaId: 'persona-1', rangeDays: 30, group: 'weekly' });
  assert.deepEqual(out, { personaId: 'persona-1', rangeDays: 30, group: 'weekly' });
  assert.deepEqual(validateTrendsHubOpts({ personaId: null }), {});
});

test('validateTrendsHubOpts: rejects non-object opts', () => {
  assert.throws(() => validateTrendsHubOpts([]), /Invalid trendsHub opts/);
  assert.throws(() => validateTrendsHubOpts('opts'), /Invalid trendsHub opts/);
});

// ---------------------------------------------------------------------------
// Channel plumbing pins
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '..');

test('trendsHub channel is declared in the contract and mirrored in preload', () => {
  const contract = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-contract.js'), 'utf8');
  const preload = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(contract, /TRENDS_HUB_LOAD:\s*'v2:trendsHub:load'/, 'contract declares the channel');
  assert.match(preload, /TRENDS_HUB_LOAD:\s*'v2:trendsHub:load'/, 'preload mirrors the channel');
  assert.match(preload, /trendsHub:\s*\{\s*\n?\s*load:/, 'preload exposes window.api.v2.trendsHub.load');
});

test('ipc-handlers registers the trendsHub handler behind the validators', () => {
  const handlers = fs.readFileSync(path.join(REPO_ROOT, 'electron', 'ipc-handlers.js'), 'utf8');
  const block = handlers.split('CHANNELS.V2.TRENDS_HUB_LOAD')[1];
  assert.ok(block, 'handler registered for CHANNELS.V2.TRENDS_HUB_LOAD');
  const head = block.slice(0, 400);
  assert.match(head, /validateSender\(event\)/, 'sender validated');
  assert.match(head, /validateAccountId\(accountId\)/, 'accountId validated');
  assert.match(head, /validateTrendsHubOpts\(opts\)/, 'opts validated');
  assert.match(head, /loadTrendsHub\(accountId, cleanOpts\)/, 'clean opts forwarded to the read model');
});
