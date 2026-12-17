'use strict';

// Device crypto + key-store tests (was tests/mesh-crypto.test.js).
//
// FU-SY-4 excised the legacy device-mesh engine. The assertions that covered
// symbols deleted with it — canonicalBytes, signEnvelope/verifyEnvelope, the
// replay tracker, the sealed-DEK handoff, the SAS words, deriveDeviceKek and
// the ORS recovery kit — were removed with the code they pinned; none of that
// behaviour exists any more. What remains covers what SURVIVES in
// electron/shared/device-crypto.js: blob encrypt/decrypt with AAD binding and
// tamper detection, byte-based key equality, and the safeStorage-backed
// mesh-keys.enc store plus its workspace-transfer exclusion.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const meshCrypto = require('../electron/shared/device-crypto');
const { createDeviceKeyStore } = require('../electron/store/device-key-store');
const { EXCLUDED_TOP_LEVEL_FILES } = require('../electron/workspace-transfer');

function makeFakeSafeStorage(opts = {}) {
  const available = opts.available !== false;
  const backend = opts.backend;
  const tag = 'ENC:';
  const fake = {
    isEncryptionAvailable() { return available; },
    encryptString(s) { return Buffer.from(tag + s, 'utf8'); },
    decryptString(buf) {
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!s.startsWith(tag)) throw new Error('bad ciphertext');
      return s.slice(tag.length);
    },
  };
  if (backend !== undefined) fake.getSelectedStorageBackend = () => backend;
  return fake;
}

function freshDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-crypto-test-'));
}

function makeAd(overrides = {}) {
  return {
    orgId: 'org-1',
    producerDeviceId: 'device-1',
    blobKind: 'delta',
    capturedAtSynced: '2026-06-28T20:00:00.000Z',
    schemaVersion: 33,
    ...overrides,
  };
}

function assertCode(fn, code) {
  assert.throws(fn, (err) => err && err.code === code);
}

test('encryptBlob/decryptBlob round-trips, authenticates AAD, and rejects tamper', () => {
  const dek = crypto.randomBytes(32);
  const otherDek = crypto.randomBytes(32);
  const payloads = [
    Buffer.alloc(0),
    Buffer.from('x'),
    crypto.randomBytes(256 * 1024 - 1),
  ];

  for (const plaintext of payloads) {
    const sealed = meshCrypto.encryptBlob(plaintext, dek, 7, makeAd());
    const opened = meshCrypto.decryptBlob(sealed, new Map([[7, dek]]), 'org-1', 33);
    assert.deepEqual(opened.plaintext, plaintext);
    assert.equal(opened.epoch, 7);
    assert.equal(opened.ad.schemaVersion, 33);

    assertCode(() => meshCrypto.decryptBlob(sealed, new Map([[7, otherDek]]), 'org-1', 33), 'E_MESH_BLOB_TAMPERED');
    assertCode(() => meshCrypto.decryptBlob(sealed, new Map([[7, dek]]), 'other-org', 33), 'E_MESH_ORG_MISMATCH');
  }

  const first = meshCrypto.encryptBlob(Buffer.from('same'), dek, 1, makeAd());
  const second = meshCrypto.encryptBlob(Buffer.from('same'), dek, 1, makeAd());
  assert.notDeepEqual(first, second, 'random GCM nonce must make repeated encryptions differ');

  const tamperedHeader = Buffer.from(first);
  tamperedHeader[12] ^= 1;
  assertCode(() => meshCrypto.decryptBlob(tamperedHeader, new Map([[1, dek]]), 'org-1', 33), 'E_MESH_BLOB_TAMPERED');

  const tamperedAlg = Buffer.from(first);
  tamperedAlg[5] = 99;
  assertCode(() => meshCrypto.decryptBlob(tamperedAlg, new Map([[1, dek]]), 'org-1', 33), 'E_MESH_UNSUPPORTED_VERSION');

  const future = meshCrypto.encryptBlob(Buffer.from('future'), dek, 1, makeAd({ schemaVersion: 99 }));
  assertCode(() => meshCrypto.decryptBlob(future, new Map([[1, dek]]), 'org-1', 33), 'E_MESH_SCHEMA_AHEAD');
});

test('base64url/base64 decoded key equality is byte-based', () => {
  const raw = crypto.randomBytes(32);
  const fromUrl = meshCrypto.b64uDec(meshCrypto.b64u(raw));
  const fromBase64 = meshCrypto.b64Dec(meshCrypto.b64(raw));
  assert.equal(meshCrypto.keyEq(fromUrl, fromBase64), true);
  assert.equal(meshCrypto.keyEq(fromUrl, crypto.randomBytes(31)), false);
});

test('device-key-store persists identity, DEKs, active epoch, ORS, and counters', async () => {
  const dir = freshDir();
  const store = createDeviceKeyStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  const identity = meshCrypto.generateDeviceKeys('A very normal laptop');
  const dek = crypto.randomBytes(32);

  await store.setIdentity(identity);
  await store.putDek(1, dek);
  await store.setActiveEpoch(1);
  await store.putORS({ checksum: 'ABCD', wrapped: true });
  const firstCounter = await store.nextBlobCounter(1);
  const secondCounter = await store.nextBlobCounter(1);

  assert.equal(store.getIdentity().deviceId, identity.deviceId);
  assert.deepEqual(store.getDek(1), dek);
  assert.equal(store.getActiveEpoch(), 1);
  assert.deepEqual(store.getORS(), { checksum: 'ABCD', wrapped: true });
  assert.equal(firstCounter, 1);
  assert.equal(secondCounter, 2);

  const file = store._pathForTests();
  assert.equal(path.basename(file), 'mesh-keys.enc');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('ENC:'), 'fake safeStorage output should be written verbatim');
});

test('device-key-store refuses unavailable or weak safeStorage without creating mesh-keys.enc', async () => {
  for (const [safeStorage, code] of [
    [makeFakeSafeStorage({ available: false }), 'E_MESH_KEYS_UNAVAILABLE'],
    [makeFakeSafeStorage({ backend: 'basic_text' }), 'E_MESH_KEYS_WEAK_BACKEND'],
  ]) {
    const dir = freshDir();
    const store = createDeviceKeyStore({ safeStorage, userDataDir: dir });
    await assert.rejects(
      () => store.setIdentity(meshCrypto.generateDeviceKeys('Nope')),
      (err) => err && err.code === code
    );
    assert.equal(store.isAvailable(), false);
    assert.equal(fs.existsSync(path.join(dir, 'mesh-keys.enc')), false);
  }
});

test('device-key-store putDek is write-once per epoch', async () => {
  const dir = freshDir();
  const store = createDeviceKeyStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  const dek = crypto.randomBytes(32);

  await store.putDek(9, dek);
  await store.putDek(9, Buffer.from(dek));
  await assert.rejects(
    () => store.putDek(9, crypto.randomBytes(32)),
    (err) => err && err.code === 'E_MESH_DEK_CONFLICT'
  );
  assert.deepEqual(store.getDek(9), dek);
});

test('device-key-store mutators serialize concurrent writes and counters', async () => {
  const dir = freshDir();
  const store = createDeviceKeyStore({ safeStorage: makeFakeSafeStorage(), userDataDir: dir });
  const deks = Array.from({ length: 12 }, () => crypto.randomBytes(32));

  await Promise.all(deks.map((dek, index) => store.putDek(index + 1, dek)));
  for (let i = 0; i < deks.length; i += 1) {
    assert.deepEqual(store.getDek(i + 1), deks[i]);
  }

  const counters = await Promise.all(Array.from({ length: 20 }, () => store.nextBlobCounter(3)));
  assert.deepEqual(counters.slice().sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
});

test('mesh-keys.enc is explicitly excluded from workspace transfer top-level files', () => {
  assert.equal(EXCLUDED_TOP_LEVEL_FILES.has('mesh-keys.enc'), true);
});
