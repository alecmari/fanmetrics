'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// DEEP-031 (backend half) — connections:list must surface compound platform_keys
// (tiktok_2, youtube_2, instagram_2, facebook_2 — loopback-auth second accounts)
// from account_platforms. Previously these were structurally invisible because
// _inferMetaPlatform/listAllStatuses only ever derived 'instagram'/'facebook'/
// 'tiktok'/'youtube' from secret-store namespace keys, never from the DB.
//
// This test bootstraps a real (temp-file) SQLite DB via electron/v2/db/index,
// writes account_platforms rows for a base + compound platform, and asserts
// listAllStatuses() emits a distinct DTO whose `platform` field is the compound
// key (e.g. 'tiktok_2') — additive, never collapsing into the base DTO.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'connections-compound-platform-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* already resolvable as real module */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { listAllStatuses, _compoundPlatformStatuses } = require('../electron/connections/ipc-handlers');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `compound-${_counter}.sqlite`);
  return bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// Minimal fake secret-store mirroring tests/connections-ipc.test.js's fixture.
function makeFakeSecretStore(initial) {
  const data = Object.assign({ meta: {}, google: {}, tiktok: {}, soundcloud: {}, spotify: {} }, initial || {});
  return {
    getEntry(ns, key) {
      const d = data[ns] || {};
      const v = d[key];
      return v ? JSON.parse(JSON.stringify(v)) : null;
    },
    getNamespace(ns) {
      return JSON.parse(JSON.stringify(data[ns] || {}));
    },
    listKeys(ns) {
      const d = data[ns] || {};
      return Object.keys(d).filter((k) => k !== 'client');
    },
    async setEntry(ns, key, entry) {
      if (!data[ns]) data[ns] = {};
      data[ns][key] = JSON.parse(JSON.stringify(entry));
    },
    async deleteEntry(ns, key) {
      if (data[ns]) delete data[ns][key];
    },
    invalidate() {},
    _raw: data,
  };
}

test('connections:list includes a distinct tiktok_2 entry when tiktok and tiktok_2 are present in account_platforms', () => {
  freshDb();
  upsertAccount({ id: 'acct-1', name: 'Artist One' });
  upsertPlatform({
    accountId: 'acct-1', platformKey: 'tiktok', basePlatform: 'tiktok',
    externalId: 'openid-primary',
  });
  upsertPlatform({
    accountId: 'acct-1', platformKey: 'tiktok_2', basePlatform: 'tiktok',
    externalId: 'openid-secondary',
  });

  const store = makeFakeSecretStore({
    tiktok: {
      'openid-primary': { refreshToken: 'rt_primary', accessExpiresAt: 999999 },
      'openid-secondary': { refreshToken: 'rt_secondary', accessExpiresAt: 888888 },
    },
  });

  const statuses = listAllStatuses(store);

  const primary = statuses.find((s) => s.platform === 'tiktok' && s.accountId === 'openid-primary');
  const secondary = statuses.find((s) => s.platform === 'tiktok_2');

  assert.ok(primary, 'base tiktok card must still be present (must keep working)');
  assert.equal(primary.connected, true);

  assert.ok(secondary, 'tiktok_2 card must be present (ACCEPTANCE)');
  assert.equal(secondary.platform, 'tiktok_2', 'platform field must be the compound platform_key');
  assert.equal(secondary.accountId, 'openid-secondary');
  assert.equal(secondary.connected, true, 'tiktok_2 has a stored credential → connected');

  // Must not collapse into the base card — the tiktok_2 entry must be a
  // distinct DTO object with its own compound platform field, separate from
  // any DTO carrying platform==='tiktok'.
  assert.notEqual(primary, secondary);
  const compoundTiktokEntries = statuses.filter((s) => s.platform === 'tiktok_2');
  assert.equal(compoundTiktokEntries.length, 1, 'exactly one tiktok_2 entry must be emitted');

  // Token-free (criterion 9) — still must hold for the new compound DTOs.
  const serialized = JSON.stringify(secondary);
  assert.ok(!serialized.includes('rt_secondary'), 'refreshToken value must not leak into the tiktok_2 DTO');
  assert.ok(!Object.prototype.hasOwnProperty.call(secondary, 'refreshToken'));
});

test('connections:list: youtube_2 (never-connected) appears with connected=false when no credential is stored', () => {
  freshDb();
  upsertAccount({ id: 'acct-2', name: 'Artist Two' });
  upsertPlatform({
    accountId: 'acct-2', platformKey: 'youtube', basePlatform: 'youtube',
    externalId: 'UC_primary',
  });
  upsertPlatform({
    accountId: 'acct-2', platformKey: 'youtube_2', basePlatform: 'youtube',
    externalId: 'UC_secondary',
  });

  // Only the primary channel has a stored credential; youtube_2 has none.
  const store = makeFakeSecretStore({
    google: { channels: { 'UC_primary': { refreshToken: 'rt', expiresAt: 123 } } },
  });

  const statuses = listAllStatuses(store);
  const yt2 = statuses.find((s) => s.platform === 'youtube_2');
  assert.ok(yt2, 'youtube_2 card must be present even when never connected');
  assert.equal(yt2.connected, false, 'no credential for UC_secondary → never-connected status');
  assert.equal(yt2.accountId, 'UC_secondary');
});

test('connections:list: instagram_2 / facebook_2 compound Meta assets are surfaced distinctly', () => {
  freshDb();
  upsertAccount({ id: 'acct-3', name: 'Artist Three' });
  upsertPlatform({
    accountId: 'acct-3', platformKey: 'instagram', basePlatform: 'instagram',
    externalId: 'asset-ig-1',
  });
  upsertPlatform({
    accountId: 'acct-3', platformKey: 'instagram_2', basePlatform: 'instagram',
    externalId: 'asset-ig-2',
  });

  const store = makeFakeSecretStore({
    meta: {
      'asset-ig-1': { systemUserToken: 'SUT1', igUserId: '1', connectedAt: 1 },
      'asset-ig-2': { systemUserToken: 'SUT2', igUserId: '2', connectedAt: 2 },
    },
  });

  const statuses = listAllStatuses(store);
  const ig2 = statuses.find((s) => s.platform === 'instagram_2');
  assert.ok(ig2, 'instagram_2 card must be present');
  assert.equal(ig2.connected, true);
  assert.ok(!JSON.stringify(ig2).includes('SUT2'), 'systemUserToken must not leak into the instagram_2 DTO');
});

test('_compoundPlatformStatuses: gracefully returns [] when DB is unavailable', () => {
  closeDatabase();
  const store = makeFakeSecretStore({});
  const result = _compoundPlatformStatuses(store);
  assert.deepEqual(result, []);
  // re-bootstrap so subsequent tests (and the exit handler) still have a valid DB/dir
  freshDb();
});

test('connections:list: base-only platforms (no _2 rows) are unaffected — no spurious compound entries', () => {
  freshDb();
  upsertAccount({ id: 'acct-4', name: 'Artist Four' });
  upsertPlatform({
    accountId: 'acct-4', platformKey: 'tiktok', basePlatform: 'tiktok',
    externalId: 'openid-only',
  });

  const store = makeFakeSecretStore({
    tiktok: { 'openid-only': { refreshToken: 'rt', accessExpiresAt: 1 } },
  });

  const statuses = listAllStatuses(store);
  const compoundEntries = statuses.filter((s) => /_\d+$/.test(s.platform));
  assert.equal(compoundEntries.length, 0, 'no compound entries should appear when none exist in account_platforms');
});
