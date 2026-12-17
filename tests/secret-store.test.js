'use strict';

// Tests for electron/store/secret-store.js (WU-B0b). No real Electron, no real
// safeStorage, no network — a fake safeStorage + a temp userData dir drive the
// store. Covers: round-trip, 0600 mode on disk, refuse-to-persist (no file)
// when encryption unavailable or weak (basic_text) backend, deep-clone
// isolation, redactSecrets leaf masking, and concurrent-write serialization.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  createSecretStore,
  redactSecrets,
} = require('../electron/store/secret-store');

// ── Fakes ─────────────────────────────────────────────────────────────────────
// A reversible "encryption" that prefixes a tag so we can prove encrypt/decrypt
// is symmetric without a real keyring. encryptString returns a Buffer (matching
// Electron's API), decryptString takes a Buffer and returns the original string.
function makeFakeSafeStorage(opts = {}) {
  const available = opts.available !== false;
  const backend = opts.backend; // e.g. 'basic_text' to exercise the weak guard
  const TAG = 'ENC:';
  const fake = {
    isEncryptionAvailable() { return available; },
    encryptString(s) { return Buffer.from(TAG + s, 'utf8'); },
    decryptString(buf) {
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!s.startsWith(TAG)) throw new Error('bad ciphertext');
      return s.slice(TAG.length);
    },
  };
  if (backend !== undefined) {
    fake.getSelectedStorageBackend = () => backend;
  }
  return fake;
}

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'secret-store-test-'));
}

function secretsFile(dir) {
  return path.join(dir, 'secrets.enc');
}

// ── Round-trip ──────────────────────────────────────────────────────────────
test('round-trip: setEntry then getEntry returns the stored value', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });

  await store.setEntry('meta', 'asset-1', {
    systemUserToken: 'tok-abc',
    igUserId: '1789',
    pageId: '5566',
    scopes: ['pages_read_engagement'],
    connectedAt: '2026-06-10T00:00:00Z',
  });

  const got = store.getEntry('meta', 'asset-1');
  assert.equal(got.systemUserToken, 'tok-abc');
  assert.equal(got.igUserId, '1789');
  assert.deepEqual(got.scopes, ['pages_read_engagement']);
});

test('round-trip: setClient stores an app-wide client object', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setClient('soundcloud', { clientId: 'cid', clientSecret: 'csecret' });
  const ns = store.getNamespace('soundcloud');
  assert.equal(ns.client.clientId, 'cid');
  assert.equal(ns.client.clientSecret, 'csecret');
});

test('round-trip: team namespace stores relay session metadata encrypted', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('team', 'session', {
    accessToken: 'team-access-token',
    refreshToken: 'team-refresh-token',
    expiresAt: 12345,
    userId: 'aaaaaaaa-0000-0000-0000-00000000aaaa',
  });
  const got = store.getEntry('team', 'session');
  assert.equal(got.accessToken, 'team-access-token');
  assert.equal(got.refreshToken, 'team-refresh-token');
  assert.equal(got.expiresAt, 12345);
});

test('round-trip: ciphertext on disk is not plaintext JSON', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('tiktok', 'open-1', { accessToken: 'PLAINTEXT_SENTINEL', refreshToken: 'r' });
  const raw = fs.readFileSync(secretsFile(dir), 'utf8');
  // Our fake prefixes ENC: — the point is the store wrote the encryptString
  // output verbatim, not a bare JSON.stringify the connector authored.
  assert.ok(raw.startsWith('ENC:'), 'on-disk content must be the encrypted blob');
});

// ── 0600 mode ────────────────────────────────────────────────────────────────
test('0600 mode: secrets.enc is owner-only on disk', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('spotify', 'app', { accessToken: 'x' });
  const mode = fs.statSync(secretsFile(dir)).mode & 0o777;
  assert.equal(mode, 0o600, `expected 0600, got ${mode.toString(8)}`);
});

// ── Refuse to persist: unavailable ───────────────────────────────────────────
test('isEncryptionAvailable false → refuse + NO file created', async () => {
  const dir = freshDir();
  const store = createSecretStore({
    safeStorage: makeFakeSafeStorage({ available: false }),
    userDataDir: dir,
  });
  await assert.rejects(
    () => store.setEntry('meta', 'asset-1', { systemUserToken: 't' }),
    (err) => err && err.code === 'E_SECRETS_UNAVAILABLE',
  );
  assert.equal(fs.existsSync(secretsFile(dir)), false, 'no secrets.enc may exist after refusal');
  assert.equal(store.isAvailable(), false);
});

// ── Refuse to persist: weak Linux backend ────────────────────────────────────
test('basic_text backend → refuse + NO file created', async () => {
  const dir = freshDir();
  const store = createSecretStore({
    safeStorage: makeFakeSafeStorage({ available: true, backend: 'basic_text' }),
    userDataDir: dir,
  });
  await assert.rejects(
    () => store.setEntry('google', 'chan-1', { refreshToken: 'r' }),
    (err) => err && err.code === 'E_SECRETS_WEAK_BACKEND',
  );
  assert.equal(fs.existsSync(secretsFile(dir)), false, 'no secrets.enc may exist with weak backend');
  assert.equal(store.isAvailable(), false);
});

test('non-weak backend value still persists', async () => {
  const dir = freshDir();
  const store = createSecretStore({
    safeStorage: makeFakeSafeStorage({ available: true, backend: 'gnome_libsecret' }),
    userDataDir: dir,
  });
  await store.setEntry('google', 'chan-1', { refreshToken: 'r' });
  assert.ok(fs.existsSync(secretsFile(dir)));
  assert.equal(store.isAvailable(), true);
});

// ── Deep-clone isolation ─────────────────────────────────────────────────────
test('deep-clone isolation: mutating a read result does not affect the store', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('meta', 'asset-1', { systemUserToken: 'tok', scopes: ['a'] });

  const first = store.getEntry('meta', 'asset-1');
  first.systemUserToken = 'TAMPERED';
  first.scopes.push('b');

  const second = store.getEntry('meta', 'asset-1');
  assert.equal(second.systemUserToken, 'tok', 'mutation must not leak back into the store');
  assert.deepEqual(second.scopes, ['a']);
});

test('deep-clone isolation: getNamespace returns an isolated copy', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('tiktok', 'open-1', { accessToken: 'a' });
  const ns1 = store.getNamespace('tiktok');
  ns1['open-1'].accessToken = 'mutated';
  ns1.injected = { accessToken: 'evil' };
  const ns2 = store.getNamespace('tiktok');
  assert.equal(ns2['open-1'].accessToken, 'a');
  assert.equal(ns2.injected, undefined);
});

// ── redactSecrets ────────────────────────────────────────────────────────────
test('redactSecrets masks every secret leaf, keeps non-secret metadata', () => {
  const input = {
    meta: {
      'asset-1': {
        systemUserToken: 'super-secret-value',
        igUserId: '1789',
        scopes: ['x'],
        connectedAt: '2026-06-10',
      },
    },
    google: {
      client: { clientId: 'cid', clientSecret: 'sssh' },
      channels: { 'c1': { refreshToken: 'r', accessToken: 'a', expiresAt: 123, reportingJobIds: ['j'] } },
    },
  };
  const out = redactSecrets(input);

  // Secret leaves masked.
  assert.equal(out.meta['asset-1'].systemUserToken, '[redacted]');
  assert.equal(out.google.client.clientSecret, '[redacted]');
  assert.equal(out.google.channels.c1.refreshToken, '[redacted]');
  assert.equal(out.google.channels.c1.accessToken, '[redacted]');

  // Non-secret metadata preserved.
  assert.equal(out.meta['asset-1'].igUserId, '1789');
  assert.deepEqual(out.meta['asset-1'].scopes, ['x']);
  assert.equal(out.meta['asset-1'].connectedAt, '2026-06-10');
  assert.equal(out.google.client.clientId, 'cid');
  assert.equal(out.google.channels.c1.expiresAt, 123);
  assert.deepEqual(out.google.channels.c1.reportingJobIds, ['j']);

  // Input not mutated.
  assert.equal(input.meta['asset-1'].systemUserToken, 'super-secret-value');
});

test('redactSecrets: leaves under a secret-keyed ancestor are all masked', () => {
  // If a whole sub-tree is keyed by a secret-looking name, every string under it
  // is masked (defends against a renamed inner field leaking).
  const out = redactSecrets({ accessToken: { nested: 'leak-me', count: 5 } });
  assert.equal(out.accessToken.nested, '[redacted]');
  assert.equal(out.accessToken.count, 5);
});

test('redactSecrets exported off the store instance too', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  const out = store.redactSecrets({ refreshToken: 'r' });
  assert.equal(out.refreshToken, '[redacted]');
});

// ── Concurrent writes serialize ──────────────────────────────────────────────
test('concurrent writes serialize under LOCK_SECRETS (no lost updates)', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });

  // Fire 20 setEntry calls for distinct keys concurrently. If the lock did not
  // serialize the read-modify-write, the last-writer-wins blob would drop most
  // of them. With the lock, all 20 survive.
  const writes = [];
  for (let i = 0; i < 20; i++) {
    writes.push(store.setEntry('tiktok', `open-${i}`, { accessToken: `t${i}` }));
  }
  await Promise.all(writes);

  const ns = store.getNamespace('tiktok');
  assert.equal(Object.keys(ns).length, 20, 'all 20 concurrent writes must persist');
  for (let i = 0; i < 20; i++) {
    assert.equal(ns[`open-${i}`].accessToken, `t${i}`);
  }
});

// ── deleteEntry + invalidate hook ────────────────────────────────────────────
test('deleteEntry removes the entry and fires onInvalidate', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setEntry('meta', 'asset-1', { systemUserToken: 't' });

  const seen = [];
  const off = store.onInvalidate((p) => seen.push(p));

  await store.deleteEntry('meta', 'asset-1');
  assert.equal(store.getEntry('meta', 'asset-1'), null);
  assert.deepEqual(seen, [{ namespace: 'meta', key: 'asset-1' }]);

  off();
  store.invalidate({ namespace: 'meta', key: 'x' });
  assert.equal(seen.length, 1, 'unsubscribed listener must not fire');
});

test('invalidate() notifies listeners without touching disk', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  let fired = null;
  store.onInvalidate((p) => { fired = p; });
  store.invalidate({ namespace: 'spotify' });
  assert.deepEqual(fired, { namespace: 'spotify' });
  assert.equal(fs.existsSync(secretsFile(dir)), false, 'invalidate must not create a file');
});

// ── Namespace / key guards ───────────────────────────────────────────────────
test('unknown namespace is rejected', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await assert.rejects(() => store.setEntry('twitter', 'k', { accessToken: 't' }), /Unknown secret namespace/);
});

test('prototype-pollution key as asset key is rejected', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  for (const bad of ['__proto__', 'constructor', 'prototype']) {
    await assert.rejects(() => store.setEntry('meta', bad, { systemUserToken: 't' }), new RegExp(`may not be "${bad}"`));
  }
});

test('listKeys returns asset keys excluding the reserved client', async () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  await store.setClient('google', { clientId: 'c', clientSecret: 's' });
  await store.setEntry('google', 'chan-1', { refreshToken: 'r' });
  await store.setEntry('google', 'chan-2', { refreshToken: 'r2' });
  const keys = store.listKeys('google').sort();
  assert.deepEqual(keys, ['chan-1', 'chan-2']);
});

test('reading a missing namespace returns {}', () => {
  const dir = freshDir();
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  assert.deepEqual(store.getNamespace('meta'), {});
  assert.equal(store.getEntry('meta', 'nope'), null);
});
