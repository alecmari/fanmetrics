'use strict';

// Security audit [13]: applyBundle() must run every imported account through the
// REAL path-safety validator (electron/shared/validate.validateAccountPayload)
// before it ever reaches store.addAccount() — because a username/pageId becomes
// an on-disk session directory name. A poisoned bundle carrying a traversal
// handle like '../escape' must be SKIPPED (fail-safe), not added; a clean
// account in the same bundle must still be added.
//
// Stubbing strategy (matches the require.cache idiom used across tests/, e.g.
// v2-import-per-account-failure.test.js and workspace-transfer.test.js):
//   - Stub ONLY ./store (electron/store) BEFORE requiring setup-profile, so we
//     can capture what gets handed to addAccount without touching the real
//     filesystem-backed store.
//   - Do NOT stub ./shared/validate — exercising the real validator is the whole
//     point of this audit.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

// ---------------------------------------------------------------------------
// Capture buffer for accounts handed to store.addAccount(). Shared by the stub
// below and reset per-test.
let added = [];

// Stub electron/store BEFORE requiring setup-profile. setup-profile.js does
// `require('./store')`, which resolves to electron/store.js from this test.
const storeResolved = require.resolve('../electron/store');
require.cache[storeResolved] = {
  id: storeResolved,
  filename: storeResolved,
  loaded: true,
  exports: {
    loadAccounts: () => ({ accounts: [] }),
    addAccount: async (a) => { added.push(a); },
    loadSettings: () => ({}),
    savePartialSettings: async () => {},
  },
};

// Now require the REAL module under test (it picks up our store stub + the real
// validator).
const { applyBundle, SCHEMA, SCHEMA_VERSION } = require('../electron/setup-profile');

// Minimal bundle that passes _validateBundle: { schema, version, accounts[] }.
function makeBundle(accounts) {
  return {
    schema: SCHEMA,
    version: SCHEMA_VERSION,
    exportedAt: '2026-05-28T00:00:00.000Z',
    accounts,
    settings: {},
  };
}

// ---------------------------------------------------------------------------

test('applyBundle: Instagram account with a traversal username (../escape) is SKIPPED, never added', async () => {
  added = [];
  const bundle = makeBundle([
    {
      _sourceId: 'src-evil',
      name: 'Poisoned Artist',
      platforms: { instagram: { enabled: true, username: '../escape' } },
    },
  ]);

  const result = await applyBundle(bundle);

  // The poisoned account must NOT have reached store.addAccount at all.
  assert.equal(added.length, 0, 'store.addAccount must not be called for a traversal handle');

  // It must not appear as created.
  assert.equal(result.created.length, 0, 'traversal account must not be in created[]');

  // It must appear in the skipped list, attributed to invalid platform data
  // (the real validator threw on the path separators in '../escape').
  assert.equal(result.skipped.length, 1, 'traversal account must be skipped exactly once');
  assert.equal(result.skipped[0].name, 'Poisoned Artist');
  assert.match(result.skipped[0].reason, /invalid platform data/);
  assert.match(result.skipped[0].reason, /path separators/);
});

test('applyBundle: a clean valid account IS added once with a sanitized payload', async () => {
  added = [];
  const bundle = makeBundle([
    {
      _sourceId: 'src-clean',
      name: 'Clean Artist',
      platforms: { instagram: { enabled: true, username: 'cleanhandle' } },
    },
  ]);

  const result = await applyBundle(bundle);

  // Exactly one account reached store.addAccount.
  assert.equal(added.length, 1, 'clean account must be added exactly once');

  const payload = added[0];
  // It went through the real validator: name preserved, platform sanitized,
  // and a fresh UUID id was assigned (UUID v4 shape).
  assert.equal(payload.name, 'Clean Artist');
  assert.deepEqual(payload.platforms, { instagram: { enabled: true, username: 'cleanhandle' } });
  assert.match(
    payload.id,
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'addAccount payload must carry the fresh UUID assigned at import time'
  );

  // The result reflects exactly one creation and no skips.
  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].name, 'Clean Artist');
  assert.equal(result.created[0].id, payload.id, 'created id must match the added payload id');
  assert.equal(result.skipped.length, 0, 'a clean account must not be skipped');
});

test('applyBundle: mixed bundle adds the clean account and skips the poisoned one', async () => {
  added = [];
  const bundle = makeBundle([
    {
      _sourceId: 'src-evil',
      name: 'Poisoned Artist',
      platforms: { instagram: { enabled: true, username: '../escape' } },
    },
    {
      _sourceId: 'src-clean',
      name: 'Clean Artist',
      platforms: { instagram: { enabled: true, username: 'cleanhandle' } },
    },
  ]);

  const result = await applyBundle(bundle);

  // Only the clean account is handed to the store; the poisoned one is filtered
  // out by the real validator before addAccount.
  assert.equal(added.length, 1, 'only the clean account should reach store.addAccount');
  assert.equal(added[0].name, 'Clean Artist');
  assert.deepEqual(added[0].platforms, { instagram: { enabled: true, username: 'cleanhandle' } });

  // The poisoned name must never appear in the captured addAccount payloads.
  assert.ok(
    !added.some((a) => a.name === 'Poisoned Artist'),
    'poisoned account must never be passed to store.addAccount'
  );

  assert.equal(result.created.length, 1);
  assert.equal(result.created[0].name, 'Clean Artist');
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].name, 'Poisoned Artist');
  assert.match(result.skipped[0].reason, /invalid platform data/);
});
