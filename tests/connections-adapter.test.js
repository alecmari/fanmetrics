'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B11 — connections-adapter: DTO → card view-model mapping.
//
// Tests the pure mapping logic in renderer/social/adapters/connections-adapter.js
// (dtoToCardVM, dtosToCardVMs). No window.api, no network, no IPC.
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

// The adapter is ESM; load it with dynamic import from the CJS test runner.
// node:test supports top-level await in test files when using --experimental-vm-modules
// or when the test file itself is .mjs — here we use a promise-returning test
// body to work within the flat-tests/ CJS constraint.

let dtoToCardVM, dtosToCardVMs;

// Helper: load the ESM adapter once before all tests.
async function _ensureLoaded() {
  if (!dtoToCardVM) {
    const mod = await import('../renderer/social/adapters/connections-adapter.js');
    dtoToCardVM = mod.dtoToCardVM;
    dtosToCardVMs = mod.dtosToCardVMs;
  }
}

// ── dtoToCardVM — unit tests ──────────────────────────────────────────────────

test('dtoToCardVM: connected Meta IG DTO → connected view-model', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'instagram',
    accountId: 'asset-1',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: ['manage_pages'],
    lastPolledAt: Date.now() - 3600_000,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.platform, 'instagram');
  assert.equal(vm.accountId, 'asset-1');
  assert.equal(vm.displayName, 'Instagram');
  assert.equal(vm.connected, true);
  assert.equal(vm.expired, false);
  assert.equal(vm.authModel, 'meta_oauth');
  assert.equal(vm.prereqBlocked, false);
  assert.ok(typeof vm.freshness === 'string', 'freshness must be a string');
  assert.ok(vm.freshness.includes('ago') || vm.freshness === 'Connected', 'freshness is reasonable');
  assert.equal(vm.lastError, null);
  assert.deepEqual(vm.scopes, ['manage_pages']);
});

test('dtoToCardVM: not-connected DTO → not-connected view-model', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'soundcloud',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.connected, false);
  assert.equal(vm.expired, false);
  assert.equal(vm.freshness, 'Not connected');
  assert.equal(vm.authModel, 'client_cred');
});

test('dtoToCardVM: expired DTO (expiresAt in the past) → expired=true + freshness label', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'tiktok',
    accountId: 'openid-1',
    connected: true,
    expiresAt: Date.now() - 86400_000, // 1 day ago
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.expired, true);
  assert.ok(vm.freshness.toLowerCase().includes('expired'), `expected 'expired' in freshness, got: ${vm.freshness}`);
});

test('dtoToCardVM: not-expired DTO (expiresAt in the future) → expired=false', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'youtube',
    accountId: 'UC123',
    connected: true,
    expiresAt: Date.now() + 3600_000,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.expired, false);
});

test('dtoToCardVM: Bluesky (keyless) → authModel=keyless, connected=true', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'bluesky',
    accountId: 'public',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.authModel, 'keyless');
  assert.equal(vm.connected, true);
  assert.equal(vm.prereqBlocked, false);
});

test('dtoToCardVM: Twitter/X → authModel=frozen, prereqBlocked=true', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'twitter',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.authModel, 'frozen');
  assert.equal(vm.prereqBlocked, true);
  assert.ok(vm.prereqNote.length > 0, 'frozen platform must have a prereqNote');
});

test('dtoToCardVM: lastError typed code is passed through', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'instagram',
    accountId: 'asset-err',
    connected: false,
    expiresAt: null,
    lastError: 'meta_token_invalid',
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.lastError, 'meta_token_invalid');
  assert.ok(vm.freshness.toLowerCase().includes('reconnect'), `expected 'reconnect' in freshness, got: ${vm.freshness}`);
});

test('dtoToCardVM: never-connected DTO (all nulls) → sensible defaults', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'spotify',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.connected, false);
  assert.equal(vm.expired, false);
  assert.equal(vm.freshness, 'Not connected');
  assert.equal(vm.lastError, null);
  assert.deepEqual(vm.scopes, []);
  assert.equal(vm.authModel, 'client_cred');
});

test('dtoToCardVM: Twitch → authModel=twitch', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'twitch',
    accountId: 'app',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.authModel, 'twitch');
});

test('dtoToCardVM: YouTube → authModel=loopback', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'youtube',
    accountId: 'UC_test',
    connected: false,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.authModel, 'loopback');
});

// ── dtosToCardVMs — integration-level mapping ─────────────────────────────────

test('dtosToCardVMs: maps all DTOs and injects app-level placeholders', async () => {
  await _ensureLoaded();
  const dtos = [
    { platform: 'instagram', accountId: 'asset-1', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'tiktok', accountId: 'openid-1', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'youtube', accountId: 'UC1', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'soundcloud', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'spotify', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'bluesky', accountId: 'public', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
  ];

  const vms = dtosToCardVMs(dtos);

  // All incoming DTOs must be present
  assert.ok(vms.some((v) => v.platform === 'instagram' && v.accountId === 'asset-1'), 'IG must be present');
  assert.ok(vms.some((v) => v.platform === 'tiktok' && v.accountId === 'openid-1'), 'TikTok must be present');
  assert.ok(vms.some((v) => v.platform === 'youtube' && v.accountId === 'UC1'), 'YouTube must be present');
  assert.ok(vms.some((v) => v.platform === 'soundcloud'), 'SoundCloud must be present');
  assert.ok(vms.some((v) => v.platform === 'spotify'), 'Spotify must be present');
  assert.ok(vms.some((v) => v.platform === 'bluesky'), 'Bluesky must be present');

  // Twitter placeholder must be injected even though no DTO was provided
  assert.ok(vms.some((v) => v.platform === 'twitter'), 'Twitter (frozen) must always be present');
  const twitterVM = vms.find((v) => v.platform === 'twitter');
  assert.equal(twitterVM.authModel, 'frozen');
  assert.equal(twitterVM.connected, false);
});

test('dtosToCardVMs: no duplicate entries for the same platform:accountId key', async () => {
  await _ensureLoaded();
  const dtos = [
    { platform: 'soundcloud', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'soundcloud', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null }, // duplicate
  ];

  const vms = dtosToCardVMs(dtos);
  const scVMs = vms.filter((v) => v.platform === 'soundcloud');
  assert.equal(scVMs.length, 1, 'duplicate DTOs must not produce duplicate view-models');
});

test('dtosToCardVMs: empty input → still injects app-level placeholders', async () => {
  await _ensureLoaded();
  const vms = dtosToCardVMs([]);
  // Should at minimum have the app-level placeholders: soundcloud, spotify,
  // twitch, bluesky, twitter.
  const platforms = new Set(vms.map((v) => v.platform));
  assert.ok(platforms.has('soundcloud'), 'SoundCloud placeholder must be present');
  assert.ok(platforms.has('spotify'), 'Spotify placeholder must be present');
  assert.ok(platforms.has('bluesky'), 'Bluesky placeholder must be present');
  assert.ok(platforms.has('twitter'), 'Twitter placeholder must be present');
  // All placeholders are not-connected
  for (const vm of vms) {
    assert.equal(vm.connected, false, `${vm.platform} placeholder must be not-connected`);
  }
});

test('dtosToCardVMs: all view-models have required fields', async () => {
  await _ensureLoaded();
  const dtos = [
    { platform: 'instagram', accountId: 'a1', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'spotify', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
  ];

  const REQUIRED = ['platform', 'accountId', 'displayName', 'connected', 'expired', 'freshness', 'lastError', 'scopes', 'authModel', 'prereqBlocked', 'prereqNote'];
  const vms = dtosToCardVMs(dtos);

  for (const vm of vms) {
    for (const field of REQUIRED) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(vm, field),
        `VM for ${vm.platform}/${vm.accountId} missing field '${field}'`,
      );
    }
  }
});

// ── Freshness label edge cases ────────────────────────────────────────────────

test('dtoToCardVM: freshness shows recent time label when lastPolledAt is set', async () => {
  await _ensureLoaded();
  const twoHoursAgo = Date.now() - 2 * 3600_000;
  const dto = {
    platform: 'facebook',
    accountId: 'asset-fb',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: twoHoursAgo,
  };
  const vm = dtoToCardVM(dto);
  // Should show something like "Last synced 2h ago"
  assert.ok(vm.freshness.toLowerCase().includes('ago') || vm.freshness === 'Connected', `Unexpected freshness: ${vm.freshness}`);
});

test('dtoToCardVM: freshness is "Connected" when lastPolledAt is null but connected', async () => {
  await _ensureLoaded();
  const dto = {
    platform: 'spotify',
    accountId: 'app',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  };
  const vm = dtoToCardVM(dto);
  assert.equal(vm.freshness, 'Connected');
});

// U-5 regression: a bluesky DTO arriving with accountId='public' (the handler's
// keyless shape) must NOT coexist with an injected bluesky:app placeholder —
// app-level platforms render exactly one card each.
test('dtosToCardVMs: app-level platforms are never duplicated by placeholders', async () => {
  await _ensureLoaded();
  const vms = dtosToCardVMs([
    { platform: 'bluesky', accountId: 'public', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
    { platform: 'spotify', accountId: 'client', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null },
  ]);
  for (const p of ['bluesky', 'spotify', 'twitch', 'soundcloud', 'twitter']) {
    const cards = vms.filter((v) => v.platform === p);
    assert.equal(cards.length, 1, `${p} must appear exactly once (got ${cards.length})`);
  }
  assert.equal(vms.find((v) => v.platform === 'bluesky').connected, true,
    'the REAL bluesky DTO wins over the placeholder');
});
