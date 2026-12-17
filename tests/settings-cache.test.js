'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-cache-test-'));
const settingsPath = path.join(TEST_BASE, 'settings.json');
const secretsPath = path.join(TEST_BASE, 'secrets.enc');

const electronPath = require.resolve('electron');
require.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { createSecretStore } = require('../electron/store/secret-store');
const settingsStore = require('../electron/store/settings-store');

function makeSettingsSecretStore() {
  let reads = 0;
  const store = {
    isAvailable: () => true,
    getEntry(namespace, key) {
      assert.equal(namespace, 'appkeys');
      reads++;
      return key === 'apifyToken' ? { secret: 'cached-secret' } : null;
    },
    setEntry: async () => undefined,
  };
  return { store, reads: () => reads };
}

function writeSettings(value) {
  fs.writeFileSync(settingsPath, JSON.stringify(value));
}

function makeFakeSafeStorage(counters) {
  const tag = 'ENC:';
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      counters.encrypts++;
      return Buffer.from(tag + value, 'utf8');
    },
    decryptString(value) {
      counters.decrypts++;
      const text = Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
      if (!text.startsWith(tag)) throw new Error('bad ciphertext');
      return text.slice(tag.length);
    },
  };
}

after(() => {
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best-effort cleanup */ }
});

test('settings cache avoids a second file and secret-store read', () => {
  const secretStore = makeSettingsSecretStore();
  settingsStore._setSecretStoreForTests(secretStore.store);
  writeSettings({ nested: { values: [1, 2] }, label: 'first' });

  const originalReadFileSync = fs.readFileSync;
  let settingsReads = 0;
  fs.readFileSync = function readFileSync(file, ...args) {
    if (path.resolve(String(file)) === settingsPath) settingsReads++;
    return originalReadFileSync.call(fs, file, ...args);
  };
  try {
    assert.equal(settingsStore.loadSettings().label, 'first');
    assert.equal(settingsStore.loadSettings().label, 'first');
  } finally {
    fs.readFileSync = originalReadFileSync;
  }

  assert.equal(settingsReads, 1);
  assert.equal(secretStore.reads(), 4, 'the four secret entries should be read once');
});

test('settings save invalidates the cache', async () => {
  const secretStore = makeSettingsSecretStore();
  settingsStore._setSecretStoreForTests(secretStore.store);
  writeSettings({ label: 'before' });
  settingsStore.loadSettings();

  const originalReadFileSync = fs.readFileSync;
  let settingsReads = 0;
  fs.readFileSync = function readFileSync(file, ...args) {
    if (path.resolve(String(file)) === settingsPath) settingsReads++;
    return originalReadFileSync.call(fs, file, ...args);
  };
  try {
    await settingsStore.savePartialSettings({ label: 'after' });
    assert.equal(settingsStore.loadSettings().label, 'after');
  } finally {
    fs.readFileSync = originalReadFileSync;
  }

  assert.equal(settingsReads, 1, 'the post-save load must re-read settings.json');
});

test('external settings mtime change invalidates the cache', () => {
  const secretStore = makeSettingsSecretStore();
  settingsStore._setSecretStoreForTests(secretStore.store);
  writeSettings({ label: 'external-before' });
  settingsStore.loadSettings();

  const originalReadFileSync = fs.readFileSync;
  let settingsReads = 0;
  fs.readFileSync = function readFileSync(file, ...args) {
    if (path.resolve(String(file)) === settingsPath) settingsReads++;
    return originalReadFileSync.call(fs, file, ...args);
  };
  try {
    writeSettings({ label: 'external-after' });
    fs.utimesSync(settingsPath, new Date('2099-01-01T00:00:00Z'), new Date('2099-01-01T00:00:00Z'));
    assert.equal(settingsStore.loadSettings().label, 'external-after');
  } finally {
    fs.readFileSync = originalReadFileSync;
  }

  assert.equal(settingsReads, 1);
});

test('settings results remain isolated from the cached object', () => {
  const secretStore = makeSettingsSecretStore();
  settingsStore._setSecretStoreForTests(secretStore.store);
  writeSettings({ nested: { values: ['original'] } });

  const first = settingsStore.loadSettings();
  first.nested.values.push('mutated');
  first.injected = true;

  const second = settingsStore.loadSettings();
  assert.deepEqual(second.nested.values, ['original']);
  assert.equal(second.injected, undefined);
});

test('secret blob cache avoids decrypts, clones results, and invalidates on writes and mtime changes', async () => {
  const counters = { decrypts: 0, encrypts: 0 };
  const store = createSecretStore({
    safeStorage: makeFakeSafeStorage(counters),
    userDataDir: TEST_BASE,
  });

  await store.setEntry('appkeys', 'one', { secret: 'first', nested: { value: 1 } });
  const first = store.getEntry('appkeys', 'one');
  const second = store.getEntry('appkeys', 'one');
  assert.equal(counters.decrypts, 1, 'cached reads should decrypt once');
  first.nested.value = 99;
  assert.equal(second.nested.value, 1, 'getEntry results must be isolated');

  await store.setEntry('appkeys', 'two', { secret: 'second' });
  assert.equal(store.getEntry('appkeys', 'two').secret, 'second');
  assert.equal(counters.decrypts, 2, 'a write must invalidate the blob cache');

  fs.writeFileSync(secretsPath, Buffer.from(`ENC:${JSON.stringify({ appkeys: { one: { secret: 'external' } } })}`));
  fs.utimesSync(secretsPath, new Date('2099-01-02T00:00:00Z'), new Date('2099-01-02T00:00:00Z'));
  assert.equal(store.getEntry('appkeys', 'one').secret, 'external');
  assert.equal(counters.decrypts, 3, 'an external mtime change must invalidate the blob cache');
});
