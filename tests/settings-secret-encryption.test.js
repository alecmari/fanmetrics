'use strict';

// SEC-1: the four formerly-plaintext settings secrets (apifyToken, youtubeApiKey,
// facebookAccessToken, twitchClientSecret) must be encrypted into the secret-store
// and NEVER persisted to settings.json in plaintext, while loadSettings() still
// transparently returns them for backend consumers. Verified with a fake
// safeStorage injected through the secret-store + settings-store DI seam.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'sec1-settings-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const settingsPath = path.join(TEST_BASE, 'settings.json');
const { createSecretStore } = require('../electron/store/secret-store');
const settingsStore = require('../electron/store/settings-store');

function makeFakeSafeStorage(available = true) {
  const TAG = 'ENC:';
  return {
    isEncryptionAvailable() { return available; },
    encryptString(s) { return Buffer.from(TAG + s, 'utf8'); },
    decryptString(buf) {
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!s.startsWith(TAG)) throw new Error('bad ciphertext');
      return s.slice(TAG.length);
    },
  };
}

function freshState(available = true) {
  try { fs.rmSync(settingsPath, { force: true }); } catch (_) {}
  try { fs.rmSync(path.join(TEST_BASE, 'secrets.enc'), { force: true }); } catch (_) {}
  const store = createSecretStore({ safeStorage: makeFakeSafeStorage(available), userDataDir: TEST_BASE });
  settingsStore._setSecretStoreForTests(store);
  return store;
}

function readSettingsFile() {
  return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
}

process.on('exit', () => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('SEC-1: saveSettings peels secrets out of settings.json into the secret-store', async () => {
  const store = freshState(true);

  await settingsStore.saveSettings({
    apifyToken: 'apify-SECRET-1234',
    youtubeApiKey: 'yt-KEY-5678',
    autoScrape: true,
  });

  // settings.json must NOT contain the plaintext secrets, but the non-secret key
  // is persisted normally.
  const onDisk = readSettingsFile();
  assert.equal(onDisk.apifyToken, undefined, 'apifyToken stripped from settings.json');
  assert.equal(onDisk.youtubeApiKey, undefined, 'youtubeApiKey stripped from settings.json');
  assert.equal(onDisk.autoScrape, true, 'non-secret key persisted');

  // The encrypted store holds them.
  assert.equal(store.getEntry('appkeys', 'apifyToken').secret, 'apify-SECRET-1234');
  assert.equal(store.getEntry('appkeys', 'youtubeApiKey').secret, 'yt-KEY-5678');

  // loadSettings() overlays them back for backend consumers.
  const loaded = settingsStore.loadSettings();
  assert.equal(loaded.apifyToken, 'apify-SECRET-1234', 'overlay restores apifyToken');
  assert.equal(loaded.youtubeApiKey, 'yt-KEY-5678', 'overlay restores youtubeApiKey');
});

test('SEC-1: savePartialSettings preserves an unset secret (round-trips via the store)', async () => {
  freshState(true);
  await settingsStore.saveSettings({ apifyToken: 'apify-KEEP-9999' });

  // A later partial patch that does NOT include the secret must not lose it.
  await settingsStore.savePartialSettings({ autoScrape: false });

  const onDisk = readSettingsFile();
  assert.equal(onDisk.apifyToken, undefined, 'secret never re-appears in settings.json');
  assert.equal(settingsStore.loadSettings().apifyToken, 'apify-KEEP-9999', 'secret survives a partial patch');
});

test('SEC-1: migratePlaintextSecrets moves legacy plaintext into the store and clears the file', async () => {
  const store = freshState(true);
  // Simulate a pre-SEC-1 settings.json with plaintext secrets.
  fs.writeFileSync(settingsPath, JSON.stringify({
    apifyToken: 'legacy-apify',
    facebookAccessToken: 'legacy-fb',
    autoScrape: true,
    _revision: 7,
  }, null, 2));

  const res = await settingsStore.migratePlaintextSecrets();
  assert.equal(res.migrated, 2, 'two plaintext secrets migrated');

  const onDisk = readSettingsFile();
  assert.equal(onDisk.apifyToken, undefined, 'plaintext apifyToken cleared from file');
  assert.equal(onDisk.facebookAccessToken, undefined, 'plaintext facebookAccessToken cleared');
  assert.equal(onDisk.autoScrape, true, 'non-secret untouched');
  assert.equal(onDisk._revision, 7, 'revision unchanged by migration');

  assert.equal(store.getEntry('appkeys', 'apifyToken').secret, 'legacy-apify');
  assert.equal(store.getEntry('appkeys', 'facebookAccessToken').secret, 'legacy-fb');
  assert.equal(settingsStore.loadSettings().apifyToken, 'legacy-apify', 'overlay serves the migrated value');

  // Idempotent: a second run migrates nothing.
  const again = await settingsStore.migratePlaintextSecrets();
  assert.equal(again.migrated, 0, 'second migration is a no-op');
});

test('SEC-1 (fix16): no encryption refuses a NEW key — never written in plaintext; a legacy plaintext key is never lost', async () => {
  freshState(false); // safeStorage unavailable
  const res0 = await settingsStore.saveSettings({ apifyToken: 'plain-fallback' });
  assert.equal(res0.success, false, 'the save is refused');
  assert.equal(res0.code, 'E_SECRETS_UNAVAILABLE');
  assert.ok(!fs.existsSync(settingsPath) || !JSON.stringify(readSettingsFile()).includes('plain-fallback'),
    'the new key never lands in settings.json');

  // A key an older build already left in plaintext stays exactly as it was.
  fs.writeFileSync(settingsPath, JSON.stringify({ apifyToken: 'legacy-plain', _revision: 1 }));
  settingsStore._setSecretStoreForTests(createSecretStore({ safeStorage: makeFakeSafeStorage(false), userDataDir: TEST_BASE }));
  const res1 = await settingsStore.savePartialSettings({ autoScrapeEnabled: true });
  assert.equal(res1.success, true, 'unrelated saves still work');
  assert.equal(readSettingsFile().apifyToken, 'legacy-plain', 'legacy key is never lost');
  assert.equal(settingsStore.loadSettings().apifyToken, 'legacy-plain');

  const res = await settingsStore.migratePlaintextSecrets();
  assert.equal(res.reason, 'encryption-unavailable', 'migration is a safe no-op without encryption');
});
