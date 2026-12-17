'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// TikTok linked accounts — one artist, two personas, two open_ids (2026-09-01).
//
// Before this, api-identity's TikTok resolver refused to dispatch when an
// artist had two connected TikTok entries ("multiple → null"), so connecting a
// second persona (Elias Thorne's `mrsynthman` beside `eliasthornemusic`) silently
// switched BOTH accounts off the official API. And the compound-row status
// lookup joined on the row's external_id/username — a handle, never an open_id
// — so the second card could only ever say "Not connected".
//
// The fix tags each credential entry with the platform ROW it was connected
// from ('tiktok' / 'tiktok_2'), threaded renderer → validator → oauth.js →
// entry, and both consumers (the scraper's identity resolver and the
// connections list) pick by that tag. These pins cover every hop.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-linked-'));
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
} catch (_) { /* fine */ }

const { resolveApiIdentity } = require('../electron/connections/api-identity');
const { validateTiktokOauthStart } = require('../electron/shared/validate');
const { createTiktokOauth } = require('../electron/tiktok/oauth');
const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount, upsertPlatform } = require('../electron/v2/write-models/accounts');
const { listAllStatuses } = require('../electron/connections/ipc-handlers');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* ignore */ }
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

function fakeStore(tiktokNs) {
  const data = { meta: {}, google: {}, tiktok: tiktokNs || {}, soundcloud: {}, spotify: {} };
  return {
    isAvailable: () => true,
    getNamespace(ns) { return JSON.parse(JSON.stringify(data[ns] || {})); },
    listKeys(ns) { return Object.keys(data[ns] || {}).filter((k) => k !== 'client'); },
    async setEntry(ns, key, entry) { data[ns][key] = entry; },
    _raw: data,
  };
}

const MAX = 'artist-mel';
const PRIMARY = { refreshToken: 'rt-a', accountId: MAX, accessExpiresAt: 1 };                       // untagged (pre-fix)
const PERSONA = { refreshToken: 'rt-b', accountId: MAX, accessExpiresAt: 1, platformKey: 'tiktok_2' };

// ── validator ────────────────────────────────────────────────────────────────

test('validateTiktokOauthStart: platformKey is optional and must be tiktok or tiktok_<n>', () => {
  assert.deepEqual(validateTiktokOauthStart({ accountId: MAX }), { accountId: MAX });
  assert.equal(validateTiktokOauthStart({ accountId: MAX, platformKey: 'tiktok' }).platformKey, 'tiktok');
  assert.equal(validateTiktokOauthStart({ accountId: MAX, platformKey: 'tiktok_2' }).platformKey, 'tiktok_2');
  assert.throws(() => validateTiktokOauthStart({ accountId: MAX, platformKey: 'instagram' }), /platformKey/);
  assert.throws(() => validateTiktokOauthStart({ accountId: MAX, platformKey: 'tiktok_' }), /platformKey/);
  assert.throws(() => validateTiktokOauthStart({ accountId: MAX, platformKey: { a: 1 } }), /platformKey/);
});

// ── oauth.js persists the tag ────────────────────────────────────────────────

test('tiktok completeFlow: persists the platformKey the card was connected from', async () => {
  const store = fakeStore({ client: { clientId: 'ck', clientSecret: 'cs' } });
  const oauth = createTiktokOauth({
    secretStore: store,
    runLoopbackFlowImpl: async () => ({
      tokens: { access_token: 'at', refresh_token: 'rt', open_id: 'open-b', expires_in: 100, scope: 'user.info.basic,user.info.stats,video.list' },
    }),
    now: () => 1000,
  });
  const { flowId } = await oauth.startFlow({ accountId: MAX, platformKey: 'tiktok_2' });
  assert.deepEqual(await oauth.completeFlow({ flowId }), { openId: 'open-b' });
  assert.equal(store._raw.tiktok['open-b'].platformKey, 'tiktok_2');
  assert.equal(store._raw.tiktok['open-b'].accountId, MAX);

  // An untagged start (older renderer / no platformKey) stores no tag — the
  // resolver treats it as the base row, exactly as every pre-fix entry.
  const { flowId: f2 } = await oauth.startFlow({ accountId: MAX });
  await oauth.completeFlow({ flowId: f2 });
  assert.equal(Object.prototype.hasOwnProperty.call(store._raw.tiktok['open-b'], 'platformKey'), false);
});

// ── the resolver: each row gets its own open_id ─────────────────────────────

test('resolveApiIdentity: a legacy untagged primary + a tagged tiktok_2 persona each resolve to their OWN open_id', () => {
  const store = fakeStore({ 'open-a': PRIMARY, 'open-b': PERSONA });
  const primary = resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok' }, { secretStore: store });
  const persona = resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok_2' }, { secretStore: store });
  assert.deepEqual(primary, { openId: 'open-a' }, 'the base row keeps the untagged (pre-fix) entry');
  assert.deepEqual(persona, { openId: 'open-b' }, 'the second persona gets the entry tagged with its row');
});

test('resolveApiIdentity: both entries tagged → each row picks its tag; a row with no entry never inherits the other', () => {
  const store = fakeStore({
    'open-a': { ...PRIMARY, platformKey: 'tiktok' },
    'open-b': PERSONA,
  });
  assert.deepEqual(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok' }, { secretStore: store }), { openId: 'open-a' });
  assert.deepEqual(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok_2' }, { secretStore: store }), { openId: 'open-b' });
  // A third row with no connection of its own must not borrow either credential —
  // that would book one persona's numbers under another.
  assert.equal(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok_3' }, { secretStore: store }), null);
});

test('resolveApiIdentity: still ambiguous → null (two untagged entries; two entries with the same tag)', () => {
  const twoUntagged = fakeStore({ 'open-a': PRIMARY, 'open-b': { ...PRIMARY, refreshToken: 'rt-b' } });
  assert.equal(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok' }, { secretStore: twoUntagged }), null);
  const sameTag = fakeStore({ 'open-a': PERSONA, 'open-b': { ...PERSONA, refreshToken: 'rt-b' } });
  assert.equal(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX, platformKey: 'tiktok_2' }, { secretStore: sameTag }), null);
});

test('resolveApiIdentity: the pre-fix contract holds — no platformKey, lone entry → it; two → null; other artist → null', () => {
  const lone = fakeStore({ 'open-a': PRIMARY });
  assert.deepEqual(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX }, { secretStore: lone }), { openId: 'open-a' });
  const two = fakeStore({ 'open-a': PRIMARY, 'open-b': PERSONA });
  assert.equal(resolveApiIdentity({ basePlatform: 'tiktok', accountId: MAX }, { secretStore: two }), null);
  assert.equal(resolveApiIdentity({ basePlatform: 'tiktok', accountId: 'artist-other', platformKey: 'tiktok' }, { secretStore: two }), null);
});

// ── connections:list — the second card shows its real state ────────────────

test('connections:list: the tiktok_2 row reports CONNECTED via the entry tagged with its row, not its handle', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'linked.sqlite'));
  upsertAccount({ id: MAX, name: 'Elias Thorne' });
  upsertPlatform({ accountId: MAX, platformKey: 'tiktok', basePlatform: 'tiktok', username: 'eliasthornemusic' });
  upsertPlatform({ accountId: MAX, platformKey: 'tiktok_2', basePlatform: 'tiktok', username: 'mrsynthman' });

  const store = fakeStore({ 'open-a': PRIMARY, 'open-b': PERSONA });
  const statuses = listAllStatuses(store);

  const second = statuses.find((s) => s.platform === 'tiktok_2');
  assert.ok(second, 'a DTO for the tiktok_2 row must be emitted');
  assert.equal(second.connected, true, 'the persona card must show its real connected state');
  assert.equal(second.accountId, 'open-b', 'and be keyed by ITS open_id, so Disconnect deletes the right entry');

  const primaries = statuses.filter((s) => s.platform === 'tiktok');
  assert.ok(primaries.some((s) => s.accountId === 'open-a' && s.connected), 'the primary entry is still listed');
  assert.equal(statuses.filter((s) => s.accountId === 'open-b').length, 1, 'open-b appears once (as tiktok_2), never duplicated as a base row');
  closeDatabase();
});

test('connections:list: a tiktok_2 row with NO tagged entry falls back to the old handle lookup and stays honest (not connected)', () => {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'linked-2.sqlite'));
  upsertAccount({ id: MAX, name: 'Elias Thorne' });
  upsertPlatform({ accountId: MAX, platformKey: 'tiktok_2', basePlatform: 'tiktok', username: 'mrsynthman' });

  const store = fakeStore({ 'open-a': PRIMARY });
  const second = listAllStatuses(store).find((s) => s.platform === 'tiktok_2');
  assert.ok(second);
  assert.equal(second.connected, false);
  closeDatabase();
});
