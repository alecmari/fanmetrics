'use strict';

// fix16 secrets-r1-2 / secrets-r2-2 / secrets-r2-3: secret-bearing files.
//   • An API key that can't be encrypted (Keychain unavailable, or secrets.enc
//     undecryptable while isAvailable() is still true) is REFUSED with a typed
//     error — never silently written to settings.json in plaintext.
//   • settings.json and Playwright storageState files are written owner-only
//     (0600). Mode only: what is saved is unchanged.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-secrets-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'Fanmetrics' } },
};

const settingsPath = path.join(TEST_BASE, 'settings.json');
const { createSecretStore } = require('../electron/store/secret-store');
const settingsStore = require('../electron/store/settings-store');
const { atomicWriteSync } = require('../electron/atomic-write');
const { saveStorageAtomic } = require('../electron/browser-launch');

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// A fake safeStorage whose machine key can be swapped (simulates a re-signed
// app / changed keychain item: old secrets.enc becomes undecryptable).
function makeKeyedSafeStorage(state) {
  return {
    isEncryptionAvailable: () => state.available !== false,
    encryptString: (s) => Buffer.from(`${state.key}:${s}`, 'utf8'),
    decryptString: (b) => {
      const t = b.toString('utf8');
      if (t[0] !== state.key) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString');
      return t.slice(2);
    },
  };
}

function reset(state) {
  for (const f of ['settings.json', 'secrets.enc']) {
    try { fs.rmSync(path.join(TEST_BASE, f), { force: true }); } catch (_) {}
  }
  const ss = createSecretStore({ safeStorage: makeKeyedSafeStorage(state), userDataDir: TEST_BASE });
  settingsStore._setSecretStoreForTests(ss);
  return ss;
}

const mode = (p) => fs.statSync(p).mode & 0o777;

test('r2-2: undecryptable secrets.enc (isAvailable still true) refuses a new key — no plaintext on disk', async () => {
  const state = { key: 'A' };
  const ss = reset(state);
  await ss.setEntry('team', 'authSession', { refresh_token: 'rt' }); // written under key A
  await settingsStore.savePartialSettings({ autoScrapeEnabled: true });
  // Next launch (cold cache) under a different machine key: secrets.enc no
  // longer decrypts, yet the store still reports available.
  state.key = 'B';
  const relaunched = createSecretStore({ safeStorage: makeKeyedSafeStorage(state), userDataDir: TEST_BASE });
  settingsStore._setSecretStoreForTests(relaunched);
  assert.equal(relaunched.isAvailable(), true, 'precondition: the store still reports available');

  await assert.rejects(
    () => settingsStore.savePartialSettings({ apifyToken: 'apify_api_NEWLYTYPEDTOKEN0123456789' }),
    (err) => err.code === 'E_SECRETS_CORRUPT' && /^Not saved: /.test(err.message) && err.keys.includes('apifyToken'),
  );
  const disk = fs.readFileSync(settingsPath, 'utf8');
  assert.ok(!disk.includes('NEWLYTYPEDTOKEN'), 'the key never lands in settings.json');
  assert.equal(JSON.parse(disk).autoScrapeEnabled, true, 'settings.json is untouched');
});

test('r1-2: Keychain unavailable refuses a new key via both save paths', async () => {
  reset({ key: 'A', available: false });
  await assert.rejects(
    () => settingsStore.savePartialSettings({ youtubeApiKey: 'AIzaLEAKLEAKLEAK' }),
    (err) => err.code === 'E_SECRETS_UNAVAILABLE' && /^Not saved: /.test(err.message),
  );
  assert.equal(fs.existsSync(settingsPath), false, 'nothing written');

  const res = await settingsStore.saveSettings({ apifyToken: 'apify_api_PLAINTEXTLEAK', autoScrapeEnabled: true });
  assert.equal(res.success, false);
  assert.equal(res.code, 'E_SECRETS_UNAVAILABLE');
  assert.equal(fs.existsSync(settingsPath), false, 'nothing written');
});

test('r1-2: a transient setEntry failure never copies a key into plaintext', async () => {
  const ss = reset({ key: 'A' });
  await settingsStore.savePartialSettings({ apifyToken: 'apify_api_ENCRYPTEDONLY' });
  assert.ok(!fs.readFileSync(settingsPath, 'utf8').includes('ENCRYPTEDONLY'));
  const realSet = ss.setEntry;
  ss.setEntry = async () => { const e = new Error('disk full'); e.code = 'ENOSPC'; throw e; };
  try {
    // Unrelated save: the overlaid, already-encrypted key is not re-encrypted,
    // so the save succeeds — and still writes no plaintext copy.
    const ok = await settingsStore.savePartialSettings({ autoScrapeEnabled: false });
    assert.equal(ok.success, true);
    assert.ok(!fs.readFileSync(settingsPath, 'utf8').includes('ENCRYPTEDONLY'), 'no plaintext copy');
    // A NEW key that can't be encrypted is refused, nothing written.
    await assert.rejects(() => settingsStore.savePartialSettings({ apifyToken: 'apify_api_SECONDKEY' }),
      (err) => /^Not saved: /.test(err.message));
    assert.ok(!fs.readFileSync(settingsPath, 'utf8').includes('SECONDKEY'));
  } finally {
    ss.setEntry = realSet;
  }
});

test('settings.json is written owner-only (0600)', async () => {
  reset({ key: 'A' });
  await settingsStore.savePartialSettings({ autoScrapeEnabled: true });
  assert.equal(mode(settingsPath), 0o600);
});

test('r2-3: atomicWriteSync mode option; storageState saved 0600 even over an older 0644 file', async () => {
  const p = path.join(TEST_BASE, 'ig-sessions', '.shared', 'storage.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, '{"cookies":[],"origins":[]}', { mode: 0o644 });
  fs.chmodSync(p, 0o644);
  const state = { cookies: [{ name: 'sessionid', value: 'x', domain: '.instagram.com', path: '/' }], origins: [] };
  await saveStorageAtomic({ storageState: async () => state }, p);
  assert.equal(mode(p), 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(p, 'utf8')), state, 'content unchanged');

  const plain = path.join(TEST_BASE, 'plain.json');
  atomicWriteSync(plain, '{}');
  assert.notEqual(mode(plain), 0o600, 'default mode unchanged for ordinary files');
});
