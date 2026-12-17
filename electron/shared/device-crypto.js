'use strict';

// Device key + local blob crypto.
//
// This module is what SURVIVED the legacy device-mesh excision (FU-SY-4). It was
// electron/mesh/crypto.js; every symbol that only served the retired mesh —
// signed envelopes, the sealed-DEK pairing ceremony, the SAS wordlist, replay
// trackers, the org recovery kit — was deleted with that engine and must not be
// reintroduced here. The implementations kept below are byte-for-byte the ones
// that shipped, moved rather than rewritten.
//
// THE EXPORT LIST IS THE CONSUMER LIST. Every exported symbol below is named by
// something that calls it; everything else is file-local, including helpers the
// exports depend on. An export nobody imports is indistinguishable from a
// supported interface, and this module has just finished being 400 lines of
// exactly that.
//
//   electron/store/device-key-store.js   MAX_BLOB_COUNTER, b64, b64Dec, keyEq
//   electron/team/controller.js          generateDeviceKeys
//   tests/helpers/legacy-sync-transport  encryptBlob, decryptBlob
//   tests/fu-sy-2-…-repro.test.js        encryptBlob, generateDeviceKeys
//   tests/shared-device-crypto.test.js   the above + b64u, b64uDec
//                                        (round-trip coverage for the b64 pair)

const crypto = require('crypto');

const BLOB_MAGIC = Buffer.from('SAM1', 'ascii');
const BLOB_VERSION = 1;
const ALG_AES_256_GCM = 1;
const AES_KEY_BYTES = 32;
const GCM_NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;
const MAX_AD_BYTES = 65535;
const MAX_BLOB_COUNTER = 0xFFFFFFFF;

function meshError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function assertBuffer(buf, label, bytes) {
  if (!Buffer.isBuffer(buf)) throw meshError('E_MESH_INVALID_BYTES', `${label} must be a Buffer`);
  if (bytes != null && buf.length !== bytes) {
    throw meshError('E_MESH_INVALID_BYTES', `${label} must be ${bytes} bytes`);
  }
}

function b64(buf) {
  assertBuffer(buf, 'base64 input');
  return buf.toString('base64');
}

function b64u(buf) {
  assertBuffer(buf, 'base64url input');
  return buf.toString('base64url');
}

function b64Dec(value) {
  if (typeof value !== 'string') throw meshError('E_MESH_INVALID_ENCODING', 'expected base64 string');
  return Buffer.from(value, 'base64');
}

function b64uDec(value) {
  if (typeof value !== 'string') throw meshError('E_MESH_INVALID_ENCODING', 'expected base64url string');
  return Buffer.from(value, 'base64url');
}

function keyEq(aBuf, bBuf) {
  if (!Buffer.isBuffer(aBuf) || !Buffer.isBuffer(bBuf)) return false;
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function u16be(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xFFFF) {
    throw meshError('E_MESH_INVALID_INTEGER', 'uint16 out of range');
  }
  const out = Buffer.alloc(2);
  out.writeUInt16BE(n, 0);
  return out;
}

function u32be(n) {
  if (!Number.isInteger(n) || n < 0 || n > 0xFFFFFFFF) {
    throw meshError('E_MESH_INVALID_INTEGER', 'uint32 out of range');
  }
  const out = Buffer.alloc(4);
  out.writeUInt32BE(n, 0);
  return out;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  const parts = [];
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${canonicalJson(v)}`);
  }
  return `{${parts.join(',')}}`;
}

function rawOf(keyObj) {
  if (!keyObj || typeof keyObj.export !== 'function') {
    throw meshError('E_MESH_INVALID_KEY', 'expected KeyObject');
  }
  const jwk = keyObj.export({ format: 'jwk' });
  if (!jwk || typeof jwk.x !== 'string') throw meshError('E_MESH_INVALID_KEY', 'missing raw public key');
  return b64uDec(jwk.x);
}

function generateDeviceKeys(deviceLabel = '') {
  const sign = crypto.generateKeyPairSync('ed25519');
  const seal = crypto.generateKeyPairSync('x25519');
  const label = String(deviceLabel || '').slice(0, 64);
  return {
    deviceId: crypto.randomUUID(),
    deviceLabel: label,
    signPrivPkcs8: b64(sign.privateKey.export({ type: 'pkcs8', format: 'der' })),
    signPub: b64u(rawOf(sign.publicKey)),
    sealPrivPkcs8: b64(seal.privateKey.export({ type: 'pkcs8', format: 'der' })),
    sealPub: b64u(rawOf(seal.publicKey)),
  };
}

function validateDek(dek) {
  assertBuffer(dek, 'DEK', AES_KEY_BYTES);
}

function encryptBlob(plaintext, dek, epoch, ad) {
  if (!Buffer.isBuffer(plaintext)) throw meshError('E_MESH_INVALID_BYTES', 'plaintext must be a Buffer');
  validateDek(dek);
  const adBuf = Buffer.from(canonicalJson(ad || {}), 'utf8');
  if (adBuf.length > MAX_AD_BYTES) throw meshError('E_MESH_AD_TOO_LARGE', 'mesh blob associated data is too large');
  const header = Buffer.concat([
    BLOB_MAGIC,
    Buffer.from([BLOB_VERSION, ALG_AES_256_GCM]),
    u32be(epoch),
    u16be(adBuf.length),
    adBuf,
  ]);
  const nonce = crypto.randomBytes(GCM_NONCE_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, nonce);
  cipher.setAAD(header);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([header, nonce, ct, tag]);
}

function resolveDek(dekLookup, epoch) {
  if (Buffer.isBuffer(dekLookup)) return dekLookup;
  if (typeof dekLookup === 'function') return dekLookup(epoch);
  if (dekLookup instanceof Map) return dekLookup.get(epoch) || dekLookup.get(String(epoch));
  if (dekLookup && typeof dekLookup === 'object') return dekLookup[epoch] || dekLookup[String(epoch)];
  return null;
}

function parseBlobHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4 + 1 + 1 + 4 + 2 + GCM_NONCE_BYTES + GCM_TAG_BYTES) {
    throw meshError('E_MESH_BLOB_TAMPERED', 'mesh blob is too short');
  }
  if (!keyEq(buf.subarray(0, 4), BLOB_MAGIC)) {
    throw meshError('E_MESH_UNSUPPORTED_VERSION', 'unsupported mesh blob magic');
  }
  const version = buf.readUInt8(4);
  const alg = buf.readUInt8(5);
  if (version !== BLOB_VERSION || alg !== ALG_AES_256_GCM) {
    throw meshError('E_MESH_UNSUPPORTED_VERSION', 'unsupported mesh blob version or algorithm');
  }
  const epoch = buf.readUInt32BE(6);
  const adLen = buf.readUInt16BE(10);
  const nonceOffset = 12 + adLen;
  if (buf.length < nonceOffset + GCM_NONCE_BYTES + GCM_TAG_BYTES) {
    throw meshError('E_MESH_BLOB_TAMPERED', 'mesh blob header length is invalid');
  }
  const header = buf.subarray(0, nonceOffset);
  const adBuf = buf.subarray(12, nonceOffset);
  let ad;
  try {
    ad = JSON.parse(adBuf.toString('utf8'));
  } catch (_) {
    throw meshError('E_MESH_BLOB_TAMPERED', 'mesh blob associated data is invalid');
  }
  return {
    epoch,
    ad,
    header,
    nonce: buf.subarray(nonceOffset, nonceOffset + GCM_NONCE_BYTES),
    ct: buf.subarray(nonceOffset + GCM_NONCE_BYTES, buf.length - GCM_TAG_BYTES),
    tag: buf.subarray(buf.length - GCM_TAG_BYTES),
  };
}

function decryptBlob(buf, dekLookup, localOrgId, localMigrationHead) {
  const parsed = parseBlobHeader(buf);
  const dek = resolveDek(dekLookup, parsed.epoch);
  if (!dek) throw meshError('E_MESH_EPOCH_UNAVAILABLE', `missing DEK for epoch ${parsed.epoch}`);
  validateDek(dek);
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, parsed.nonce);
    decipher.setAAD(parsed.header);
    decipher.setAuthTag(parsed.tag);
    plaintext = Buffer.concat([decipher.update(parsed.ct), decipher.final()]);
  } catch (_) {
    throw meshError('E_MESH_BLOB_TAMPERED', 'mesh blob authentication failed');
  }
  if (localOrgId && parsed.ad && parsed.ad.orgId !== localOrgId) {
    throw meshError('E_MESH_ORG_MISMATCH', 'mesh blob belongs to a different org');
  }
  if (localMigrationHead != null && parsed.ad && parsed.ad.schemaVersion != null) {
    const incoming = Number(parsed.ad.schemaVersion);
    const local = Number(localMigrationHead);
    if (Number.isFinite(incoming) && Number.isFinite(local) && incoming > local) {
      throw meshError('E_MESH_SCHEMA_AHEAD', 'mesh blob was produced by a newer schema');
    }
  }
  return { plaintext, ad: parsed.ad, epoch: parsed.epoch };
}

module.exports = {
  MAX_BLOB_COUNTER,
  b64,
  b64u,
  b64Dec,
  b64uDec,
  keyEq,
  generateDeviceKeys,
  encryptBlob,
  decryptBlob,
};
